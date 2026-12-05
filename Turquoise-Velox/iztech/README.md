# Turquoise-Velox IZTECH — 8m Depar + 1m Otonom Fren Firmware'i

**IZTECH RoboLeague — Hızlı Çizgi** kategorisi (8 m düz siyah çizgi + 1 m beyaz fren alanı, beyaz muşamba zemin) için üretici (`ATLAS 1.4.3`) donanım tabanı ve `MEBSTART` kumanda mantığı üzerine sıfırdan yazılmış özel sürüm.

---

## 1. Dosya Yapısı (Arduino IDE'de 5 Sekme)

`Turquoise-Velox/iztech/iztech.ino` açıldığında 5 sekme görünmelidir:
`iztech` | `Motors` | `RunControl` | `Sensors` | `UI`

---

## 2. 3S Pil ve PWM Rehberi (KRİTİK DONANIM KURALLARI)

1. **Türbin Beslemesi (HAYATİ):** 3S pil kullanırken emiş türbini **ASLA** 3S ana hattan beslenmez. Yalnızca 3S balans soketinin **2S ucuna (`GND` + `2S` = 7.4–8.4 V)** bağlayın ve kart üzerindeki **`SB1` köprüsünü AÇIK** bırakın.
2. **3S Voltaj & Isı Sınırı:**
   - ATLAS kılavuzu (s.5, s.27): 3S çalışma üst sınırı **12.4 V** (hücre başı ~4.13 V şarj); 3S koşu süresi **< 8 sn** (8 m depar zaten ~2.0–2.5 sn sürer).
   - 78M05 lineer regülatörü 3S'de 2S'ye göre ~2.2× daha fazla ısı üretir → pil takılı kalma süresini **20–25 saniyenin altında** tutup her maç/deneme arası 1–2 dk soğutun.
3. **PWM Önerisi (`BASE_VELOCITY_PWM = 150`, ARMED'de `SW2` ile `+10`):**
   - **3S'de `210 PWM` uygundur** (`~10.0 V` etkin motor gerilimi, 8 m depar `~2.0 sn`, aktif fren + 215 vakum ile fren mesafesi `~55–75 cm`).
   - Sahada mutlaka kademeli çıkın: **`150 → 180 → 200 → 210 PWM`** (`SW2` ile 3 basış = 180, 6 basış = 210).
   - `230–250 PWM` 3S'de 1 metrelik fren alanını aşma riski taşır; yalnız gerçek muşamba zeminde fren payı ölçüldükten sonra denenmelidir.

---

## 3. Çalışma Mantığı

- **Kesikli çizgi / kesişim / viraj durum makinesi yoktur** — yalnızca 8 m düz hat için 3S'de 4+ m/s hızda salınımsız, aşırı sönümlü (`KP=0.018`, `KD=0.650`, `±110` direksiyon tavanı) tam-sayı PD ve 250 ms patinaj önleyici yumuşak kalkış rampası çalışır.
- **Yatay Başlangıç / Bitiş Çizgisi:** `≥ 8` sensör birden siyah olduğunda robot hiç yalpalamadan dümdüz geçer.
- **Parlama Korumalı Dinamik Işık (`Sensors.ino`):** Spor salonu spot ışığı altında parlak beyaz muşambada kontrast %55 düşse bile siyah çizgiyi kaybetmez, pist ortasında yanlış fren tetiklemez.
- **3 Aşamalı Otonom Bitiş Frenlemesi (`activeSensorsCount == 0` × 4 ardışık kare = 3 ms):**
  1. **Aşama 0 — Arka Geçiş Gecikmesi (`FINISH_CLEAR_DELAY_MS = 20 ms`):** Türbin anında **215 PWM maksimum vakuma** çıkarılırken robotun **24.5 cm**'lik arka gövdesinin bitiş çizgisini temiz geçmesi için kısa düz geçiş.
  2. **Aşama 1 — Kademeli Ters-İtki + Maksimum Vakum (`BRAKE_REVERSE_PWM = 145`, `BRAKE_REVERSE_TIME_MS = 170 ms`):** Seçili hıza orantılı ters itki (`-145 → 0 PWM`, sol/sağ eşit) + `215 PWM` vakum yere yapıştırmasıyla zınk frenleme.
  3. **Aşama 2 — Elektromanyetik Kısa-Devre Freni + Vakum Kilidi (`BRAKE_HOLD_TIME_MS = 350 ms`):** Sürücüler açıkken (`INH=1`) motor uçları `0 PWM`'de kısa devre edilerek geri kaçma ihtimali sıfırlanır ve kalan atalet tamamen öldürülür.
  4. **Aşama 3 — Kalıcı Kilit (`disableRobot`):** Motorlar ve türbin kapanır (`INH=0`), robot 1 m alan içinde tamamen hareketsiz kalır.

---

## 4. Sahada Hızlı Fren İnce Ayarı (`iztech.ino`)

| Gözlem (gerçek muşamba pistinde) | Ne değiştirilmeli? |
|---|---|
| Robot çok erken duruyor (arkası bitiş çizgisinde kalıyor) | `FINISH_CLEAR_DELAY_MS` artır (`20 → 45 → 70 ms`) veya `BRAKE_REVERSE_PWM` azalt (`145 → 120`) |
| Robot 1 m sınırına çok yaklaşıyor (> 85 cm) | `FINISH_CLEAR_DELAY_MS` düşür (`20 → 0 ms`), ardından `BRAKE_REVERSE_PWM` artır (`145 → 165`) veya `BRAKE_REVERSE_TIME_MS` artır (`170 → 200 ms`) |
| Robot durduktan sonra hafifçe geri tepiyor | `BRAKE_REVERSE_TIME_MS` azalt (`170 → 140 ms`) veya `BRAKE_REVERSE_PWM` azalt (`145 → 125`) |
| 2S pille deneme yapıyorsanız (`150–180 PWM`) | `FINISH_CLEAR_DELAY_MS` değerini `50–80 ms` yapın |

---

## 5. Doğrulama

```powershell
powershell -ExecutionPolicy Bypass -File .\Turquoise-Velox\iztech\Validate.ps1
```
