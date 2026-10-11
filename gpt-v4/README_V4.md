# GPT v4 - geliştirme ve saha doğrulama notları

Tarih: 5 Ekim 2026. Kaynak: değişmeden korunan v3.8.
Bu sürüm bir **geliştirme adayıdır**; gerçek robotta tur/sürüş doğrulaması yapılmadı.
Arduino'da bu klasördeki `gpt-v4.ino` açılır; beş sekme birlikte derlenir.
Uno / ATmega328P 16 MHz hedefi kullanılır. Karta otomatik yükleme yapılmaz.

## Kullanım farkları

- Başlangıç PWM 150, butonla seçim 60..250, türbin PWM 200 korunur.
- SW2 siyah çizgi/beyaz zemin; SW1 beyaz çizgi modu. İki polaritede aynı kayıp mantığı çalışır.
- Geçersiz kalibrasyon artık 60 saniye sonunda veya SW2 uzun basılarak atlanmaz.
  LED0/LED1 uyarısında herhangi bir butona basıp bırakmak yeniden kalibrasyon başlatır.
  Kalibrasyonun her sensörde yeterli kontrast görmesi zorunludur.
- RUN sırasında SW1+SW2, sensör hatası ve 1200 ms çizgi kaybı zaman aşımı:
  motor/türbin PWM sıfır, sürücüler kapalı, yeniden başlamak için reset.
- Ön-vakum sırasında da SW1+SW2 geçerlidir. Ön-vakumun sonunda HIGH sinyalle koşu başlamaz.
- Normal MEBSTART STOP 80 ms teyitten sonra o andaki iki teker komutundan
  500 ms içinde monoton azalır. Tekerlerden biri geri sürülüyorsa doğrudan kapatılır.
  "Anında kapatma" elektriksel komut anlamındadır; mekanik durma mesafesi ölçülmedi.

## Kesik boşluklarında hız

Eski koşulsuz 160 PWM sınırı güvenilir düz girişte kaldırıldı.
Son en az 20 ms boyunca:

1. Algı gerçek dar bir küme olmalı (sensör adedi yanında toplam yayılım da kontrol edilir).
2. Merkez hatası <=1500 olmalı.
3. Son direksiyon düzeltmesi <=100 PWM olmalı.

Bu koşullarda kayıp anındaki taban PWM korunur. Boşlukta hız rampasına devam edilmez.
Koşullar sağlanmazsa kesik sınıfında en fazla 160 PWM uygulanır; viraj kaybı ayrı 15 ms köprü kullanır.
Hızlı mod **boşlukta daha uzun kör gitmez**; süre uygulanan PWM'e göre hesaplanıp
kayıp olayının başında sabitlenir. Yeniden yakalama bandı da aynı süreyi kullanır.

| Köprüde taban PWM | Azami kör pencere |
|---:|---:|
| 150 ve altı | 120 ms |
| 160 | 113 ms |
| 200 | 90 ms |
| 250 | 72 ms |

Bu değerler ölçülmüş fiziksel mesafe değil, sınırlı bir PWM-zaman bütçesidir.
Pil, motor, patinaj, fan, pist ve çizgi geometrisi nedeniyle aynı PWM aynı mesafeyi garanti etmez.
Çizgi daha erken gelirse üç tutarlı dar konumla köprüden hemen çıkılır.
Arama başladığında merkez bandı kalkar; tutarlılık/dar küme teyidi devam eder.

## Kontrol ve sensör değişiklikleri

- ADC normal okumalar arasında açık kalır; her MUX değişiminden sonra ilk dönüşümü
  atma korunur. Başlangıçta ısınma dönüşümü atılır. 100 us ADC zaman aşımı hata kilitler.
- ADC normalleştirmesinde güvenli 16-bit aritmetik, konum toplamında gerekli 32-bit kullanılır.
- KP=0.05, KD=0.35 değerleri derleme anında 0.001 hassasiyetli katsayılara çevrilir.
  Çalışma anında kayan nokta hesabı yapılmaz. Türev ölçülen örnek aralığına normalize edilir.
- `DERIVATIVE_REFERENCE_US=1000`: eski sürümün gerçek çevrimi ölçülmediğinden başlangıç
  referansıdır; aynı KP/KD sayıları birebir aynı fiziksel tepki garantisi değildir.
- Hedef çevrim 750 us; `controlMaxExecutionUs` ve `controlOverrunCount` RAM tanıları
  eklendi. Otomatik seri çıktı yok; ölçüm yapmak için ayrı tanı kurulumu gerekir.
- 20 ms ve üzeri RUN servis/örnek gecikmesinde kapatma uygulanır. Bu bir donanım watchdog'u
  değildir; CPU tamamen kilitlenirse yazılımın yeniden çalışması olmadan devreye giremez.
- Kavşak algısı offline durumunu iptal edemez. Yeniden etkinleşme yalnız kabul edilebilir dar hatta olur.
- Uç-only okuma doğrudan takip edilmez; viraj/arama durumunda tutarlı uç okumaları yön ipucu sağlar.
- Arama ilk T=250 ms, sonra ters yönde 2T, sonra 2T düzenindedir; başlangıç yönünün
  her iki tarafını tarar. Gerçek dönüş açıları sahada ölçülmelidir.

## Testleri tekrar çalıştırma

`Validate.ps1` taşınabilir/kurulu bir native g++ ve Arduino CLI ister. Bağımlılık kurmaz,
yalnız TEMP altında çıktı üretir. `-NativeCompiler` parametresine g++.exe'nin mutlak yolunu verin;
Arduino IDE varsayılan konumda değilse `-ArduinoCli` parametresini de verin.
Testler `gnu++11`, `-O2 -Wall -Wextra -Werror` ile derlenir; ayrıca gerçek AVR hedef derlemesi yapılır.

Simülasyon gerçek .ino dosyalarını içerir. Düz/kesik takip, 200 PWM geçişi, kavşak/köşe,
duruş, ADC hatası, dinamik köprü, belirsiz kümeler ve giriş akışları ayrı sınanır.
Sahte fizik motor ataleti, tutunma ve vakum etkisini doğrulamaz.

## İlk saha denemesi

1. Önce tekerler boştayken START/STOP, ön-vakum iptali ve SW1+SW2 kapatmasını doğrulayın.
2. Yerde önce 60..100 PWM, ardından eski referans 150 PWM ile tam tur doğrulayın.
3. Çizgi tamamen kaybolduğunda ileri sıçrama olmadan kapanmayı doğrulayın.
4. 150 PWM referans turu ile kesik giriş/çıkış videosu ve süreyi kaydedin.
5. Hızı kademeli yükseltin; 200/250 PWM masaüstü test sonucu pist güvenliği onayı değildir.
6. Kalibrasyon, döngü süresi, PD davranışı ve gerçek durma mesafesi doğrulanmadan yarış sürümü saymayın.

Üretici dosyalarının lisans başlıkları korunmuştur. Bu değişiklikler yeni dağıtım izni vermez.