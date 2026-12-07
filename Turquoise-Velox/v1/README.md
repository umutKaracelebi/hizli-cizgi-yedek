# Turquoise-Velox v1 — ATLAS 1.4.3 Yarış Firmware'i

Üretici (`ATLAS 1.4.3`) donanım mimarisi ve doğrulanmış `MEBSTART` başlatma/durdurma akışı üzerine sıfırdan yazılmış, **süre tabanlı manevra içermeyen** (tamamen sensör geometrisi ve mantık tabanlı), yarışma aydınlatma değişimlerine dayanıklı yüksek performanslı çizgi izleyen yazılımı.

---

## 1. Dosya Yapısı (Arduino IDE Kuralları)

Arduino IDE'de bu klasördeki **`v1.ino`** dosyasını açtığınızda üst sekme çubuğunda **6 dosya** görünmelidir:

| Dosya | Görevi |
|---|---|
| `v1.ino` | Kullanıcı/ileri parametreler, `setup()`, `loop()`, kalibrasyon doğrulama kapısı |
| `Motors.ino` | Üretici BTN9960LV sürücü, Timer1 (~20.05 kHz), Timer2 (~31.37 kHz) ve **diferansiyel koruyan doygunluk** (`mixDifferentialMotors`) |
| `Sensors.ino` | Boru hatlı (pipelined) 16 kanal QRE1113GR ADC (~300 µs), hızlı/gürültü-redli süpürme kalibrasyonu, sabit-nokta normalizasyon ve **dinamik ortam ışığı telafisi** |
| `TrackLogic.h` | Saf geometri ve sensör geçmişi tabanlı durum makinesi (kesikli çizgi, 90° L-köşe, akut V-köşe, artı kesişim/loop, çoklu küme) |
| `RunControl.ino` | Birebir korunan MEBSTART durum makinesi, 750 µs sabit frekanslı tam-sayı PD döngüsü, köşe kurtarma ve donanım güvenlik kilitleri |
| `UI.ino` | Üretici LED/buton port işlemleri ve aktif-LOW MEBSTART okuma yardımcıları |

> **Uyarı:** Yüklerken asla yalnızca `v1.ino` dosyasını kopyalamayın; klasördeki tüm `.ino` ve `TrackLogic.h` dosyaları birlikte olmalıdır. (`tests/` klasörü yalnızca masaüstü doğrulama içindir, karta derlenmez.)

---

## 2. Korunan Üretici ve MEBSTART / Kumanda Davranışı

Üretici donanım pinleri, Timer1/2 PWM frekansları, buton akışı ve MEBSTART kumanda davranışı birebir korunmuştur:

1. **Açılış:** `bootAnimation()` (LED2 20 kez hızlı yanıp söner).
2. **Çizgi Modu Seçimi:**
   - **`SW2`**: Beyaz zemin üzerine **siyah çizgi** (Pist 1, Fibonacci, Robotex — `invertSensorReads = true`)
   - **`SW1`**: Siyah zemin üzerine **beyaz çizgi** (`invertSensorReads = false`)
   - Parmak çekilene kadar beklenir (kalibrasyona sıçrama önlenir).
3. **Kalibrasyon (`calibrateSensors`):**
   - Robotu çizgi üzerinde 16 sensörün tamamı hem siyahı hem beyazı görecek biçimde birkaç kez sağa-sola gezdirin.
   - **Canlı LED geri bildirimi:** Tarama sırasında LED'ler yavaş (200 ms) yanıp söner; **16 sensörün tamamı** yüksek ve dengeli kontrastı yakaladığında LED'ler hızlı (70 ms) yanıp sönmeye geçer → artık hazırsınız!
   - Bitirmek için **SW1 veya SW2**'ye basın; kalibrasyon kapısı geçtiğinde `confirmAnimation` oynar (başarısız kalibrasyonda sahte onay çakması yapılmaz).
   - **Kalibrasyon kapısı (`waitForValidCalibration`):** Herhangi bir sensör çizgiyi kaçırmışsa veya kontrast dengesizse LED0/LED1 sırayla yanıp söner ve koşu başlamaz; herhangi bir butona basarak doğrudan yeniden kalibrasyon yapabilirsiniz.
4. **MEBSTART Akışı (`run`):**
   - **WAIT_IDLE:** D4 (GO) hattının 50 ms kesintisiz 5V (HIGH) bekleme seviyesinde olduğu doğrulanır.
   - **ARMED:** LED0 anında yanıp 500 ms arayla yanıp söner.
     - **`SW1`**: Hızı `-10 PWM` azaltır (`MIN_VELOCITY_PWM = 60`).
     - **`SW2`**: Hızı `+10 PWM` artırır (`MAX_VELOCITY_PWM = 250`). (Varsayılan başlangıç: `100 PWM`; 150 için 5 kez, 210 için 11 kez SW2).
   - **Kumanda 1. Basış (START — 0V LOW, 60 ms teyit) → PREVACUUM:**
     - Tekerlek sürücüleri uykuda (`INH = 0`, 5V hattında gereksiz BTN9960LV uyandırma darbesi yok ve tekerlekler donanımsal olarak durgun) tutulurken emiş türbini 1000 ms boyunca `0 → IMPELLER_PWM (200)` rampalanır (LED2 hızlı çakar).
     - Ön-vakum sırasında kumandadan **STOP (5V HIGH, 80 ms)** gelirse ön-vakum iptal edilir, türbin kapatılır ve tekrar **ARMED** durumuna dönülür.
     - Ön-vakum sırasında **SW1 + SW2** basılırsa anında kalıcı kilide geçilir.
   - **RUN (Otonom Koşu):**
     - Tüm 3 LED yanar. Tekerlekler 150 ms yumuşak kalkış rampasıyla başlar; türbin koşu boyunca kesintisiz tam güçte (`IMPELLER_PWM`) kalır.
   - **Kumanda 2. Basış (STOP — 5V HIGH, 80 ms teyit):**
     - İleri sürüşte mevcut gerçek tekerlek PWM'lerinden 500 ms doğrusal fren rampası; geri dönüş/pivot veya acil duruşta (**SW1 + SW2**) anında kesme.
   - **KALICI KİLİT (`disableRobot`):**
     - Motorlar ve türbin `0`, sürücüler uyku (`INH = 0`), LED0+LED1 saniyede bir kısa çakar. 3. veya 4. kumanda basışı robotu yeniden çalıştırmaz (yeniden başlatma için kart RESET/güç çevrimi gerekir).

---

## 3. Süre Tabanlı Olmayan Saf Mantık / Geometri Kuralları (`TrackLogic.h`)

Eski sürümlerdeki `15 ms` köşe köprüsü, `120 ms` kesik zamanlayıcısı, `50 ms` kavşak kilidi ve `250 ms` zamanlı iki yönlü arama **tamamen kaldırılmıştır**. Hız `60 PWM` de olsa `250 PWM` de olsa hiçbir süreyi yeniden ayarlamanız gerekmez:

| Sensör Durumu | Geometrik Koşul | Robot Davranışı |
|---|---|---|
| **Normal Çizgi (`PAT_LINE`)** | Tek küme (1–6 sensör, uç `S0` ve `S15` dahil!) | Sabit-nokta tam-sayı PD + diferansiyel koruyan motor karıştırma |
| **Beyaz Boşluk — Merkezden Çıkış (`MODE_DASH_STRAIGHT`)** | Beyaza çıkmadan önce siyah çizgi merkez koridordaydı (`S3..S12`, `±3400` ≈ ±27 mm; normal viraj hafızası `±2600` içinde 6 karede / 4.5 ms'de ve 1–6 sensör genişliğinde temizlenir; tek karelik kesik-ucu paraziti reddedilir) | **Hiçbir yere sapmadan tam düz devam** (`L = R = base`). Tek karelik gürültü ve uç kenardaki kısa leke elenir (`4` kare uç teyidi); merkez bandında (`±4500`) 2 ardışık tutarlı karede tekrar PD'ye geçer |
| **Beyaz Boşluk — Soldan / Sağdan Çıkış (`MODE_TURN_LEFT` / `RIGHT`)** | Beyaza çıkmadan önce çizgi dış kenara (`S0..S2` veya `S13..S15`, `2` ardışık kare) taşmış ya da 90°/V-köşe koluna girmişti | **0 ms gecikmesiz** anında dar eksenli pivot (`+outer / -inner`). Çizgi görüldüğü ilk karede dönüş frenlenir (aşım önlenir), 2. tutarlı karede türev sıfırlanarak PD'ye dönülür |
| **90° L-Köşe Kolu (`PAT_CORNER_LEFT` / `RIGHT`)** | Yalnız tek dış kanat siyah (`S0..S11` veya `S4..S15`, karşı dış kanat tamamen beyaz) | Merkezden kaçık yaklaşılsa bile kesişimle **asla karıştırılmaz**. 5 ardışık karede (3.75 ms) teyit edilip eğik `+` kesişim başlangıçları elenir; teyit sonrası hedef dış kenara kaydırılarak erken ve keskin dönüş başlatılır |
| **Artı Kesişim / Loop Geçişi (`MODE_INTERSECTION`)** | Her iki dış kanat birden (`S0..S3` VE `S12..S15`, `≥ 2` şer sensör) siyah veya `≥ 13` sensör siyah | **Hiç sapmadan tam düz devam** (`L = R = base`). Eğik çıkıştaki tek taraflı artı kolu yoksayılır; temiz çıkış çizgisi (`≤ 6` sensör) 2 kare görülünce **anında** (~1.5 ms) kilidi açar |
| **Ayrık Çoklu Küme (`PAT_SPLIT`)** | Arada `≥ 2` beyaz sensörlü birden fazla siyah blok (ör. akut V-köşe yaklaşımı veya Fibonacci işaret karesi) | Önceki konuma en yakın küme pürüzsüz izlenir; yalnız yakınlaşan V-kolu (`≤ 4200` ≈ 33.6 mm) `exitDir` hafızasına işlenir — 40 mm uzaktaki Fibonacci 2×2 cm işaret kareleri ve komşu parkur çizgileri dönüş tetiklemez |

*(Not: Yalnızca donanım güvenliği için mod-bazlı emniyet kesmeleri bulunur — düz beyaz kaçışta `500 ms`, tek yönlü pist-dışı pivotta `500 ms`, pist-dışı koyu zemin / takılı kesişimde `450 ms`, döngü kilitlenmesinde `20 ms` ve ADC arızasında anında kesme; bunlar normal sürüş manevralarını değiştirmez.)*

---

## 4. Kalibrasyon, Işık Hassasiyeti ve Performans Optimizasyonları

1. **Gerçek 1333 Hz (750 µs) Döngü Bütçesi:**
   - Eski `gpt-v5` loglarında her döngü 1150–1448 µs sürüp %100 bütçe aşımı yaşıyordu (sensör başına çift ADC okuma + `micros()` polling).
   - `v1` ADC'yi sürekli açık tutar (`ADEN=1`), MUX kanalını okuma biter bitmez sonraki sensöre çevirip `8 µs` tedbirli yerleşme payı (~11–12 µs toplam yerleşme) ile komşu kanal sızmasını önler, `micros()` yerine çevrim sayacı zaman aşımı kullanır ve kontrol döngüsünde **sıfır `float`** / sensör döngüsünde **sıfır bölme** çalıştırır.
2. **Hızlı ve Dengeli Kalibrasyon:**
   - Eski 80 taramalık (~88 ms) toplama penceresi hızlı el süpürmesinde 20 mm siyah çizgiyi kaçırıyordu (`gpt-v5` Seq 1/3/8 loglarında görülen düşük kontrastlı tekil sensör hatası).
   - `v1` 3-örnekli medyan + 2 ardışık teyit (~1.8 ms) kullanarak hem anlık paraziti eler hem de hızlı süpürmede 16 sensörün tamamında gerçek siyah/beyaz sınırlarını yakalar.
   - Denge kapısı (`CAL_MIN_CONTRAST = 40`, `CAL_MIN_BALANCE_PCT = %35`) herhangi bir sensörün eksik kalibrasyonla piste çıkmasını engeller.
3. **Değişken Yarışma Aydınlatmasına Dayanıklılık (Gölge Korumalı):**
   - Sensör başına tam `[min..max] → [0..255]` Q8 sabit-nokta normalizasyonunun ardından, her karede hem anlık kontrast (`frameMax - frameMin ≥ 70`) hem de gerçek çizgi tepe şartı (`frameMax ≥ 100`) sağlanırsa **0 kare gecikmeli dinamik eşik** uygulanır. Bu sayede parlak spot parlamasında (~%60 kontrast kaybına kadar) çizgi kaybolmazken, beyaz boşluktaki gölge/ek yeri gradyanları hayalet siyah çizgiye dönüşmez.
   - Tam beyaz boşluk veya tam siyah kesişim gibi tekdüze karelerde ise yavaş takip edilen ortam taban/tepe orta noktası (`ambientFloorQ4 / ambientPeakQ4`) kullanılır.
   - Merkez temizleme mantığı 1–4 aktif sensörü desteklediğinden hem **20 mm Fibonacci** hem de **15 mm Robotex** çizgileriyle uyumludur.
4. **Diferansiyel Koruyan Motor Karıştırma (`mixDifferentialMotors`):**
   - `210–250 PWM` gibi yüksek taban hızlarda ileri sınır (`250`) aşıldığında taşan miktar iç tekeri yavaşlatmaya/terslemeye aktarılır; robot düzlükte tam seçili hızda giderken virajda direksiyon torkunu %100 koruyup otomatik yavaşlar.

---

## 5. Yükleme ve Doğrulama

### Arduino IDE (USBasp)
1. `Turquoise-Velox/v1/v1.ino` dosyasını açın (6 sekmenin tamamı görünmeli).
2. **Kart:** `Arduino Nano` · **İşlemci:** `ATmega328P` · **Programlayıcı:** `USBasp`.
3. **Taslak → Programlayıcı ile Yükle** (`Ctrl + Shift + U`).

### Otomatik Masaüstü + AVR Derleme Doğrulaması
```powershell
powershell -ExecutionPolicy Bypass -File .\Turquoise-Velox\v1\Validate.ps1
```

### Donanım Güvenlik Hatırlatması
- 78M05 regülatör ısınması nedeniyle kesintisiz açık kalma süresini **45 saniye** altında tutun; koşular arası 1–2 dk soğutun.
- Türbin yalnızca **2S (7.4 V / maks 8.4 V)** balans ucundan beslenmeli ve `IMPELLER_PWM ≤ 215` tutulmalıdır.
- İlk saha testini mutlaka düşük hızda (`100 PWM` varsayılan) yapıp MEBSTART START/ön-vakum iptali/STOP davranışını tekerlekler boştayken doğruladıktan sonra kademeli olarak (`SW2` ile 130 → 160 → 190 → 210+) hız yükseltin.
