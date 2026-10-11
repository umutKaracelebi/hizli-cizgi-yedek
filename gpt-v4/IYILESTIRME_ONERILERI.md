# GPT v4 - iyileştirme önerileri

Tarih: 11 Ekim 2026. Kaynak: `gpt-v4/` kod incelemesi.

Doğrulama durumu: `Validate.ps1` (MSYS2 g++ + Arduino CLI) çalıştırıldı. Native testlerin
tümü (T1–T11, S1–S9) geçti. AVR derlemesi (Uno): flash 9022 B (%27), SRAM 358 B (%17).
Robotta deneme yapılmadı; aşağıdaki öneriler uygulanmadı.

Genel değerlendirme: v4'ün güvenlik katmanı (STOP anlık görüntüsü, kalibrasyon kapısı,
ADC zaman aşımı, sayaç taşması) önceki sürümlerden belirgin şekilde sağlam. Hız/tur
performansı tarafında ise önemli kazanım alanı var.

## Öncelik 0 - masa başında, düşük risk

### 1. Sürüm kontrolü ve lisans

- gpt-v4 bu belgeyle birlikte ilk kez commit edildi (öncesinde `?? gpt-v4/` idi).
- Depoda yaklaşık 100 MB zip/video var; depo boyutu ve klonlama süresini büyütür.
- Üretici kodu CC BY-NC-ND 4.0. `yedek` remote'u herkese açık; değiştirilmiş sürümler
  yalnız özel depoya (`origin`) itilmeli.

### 2. Doygunlukta direksiyon payının kaybı (en önemli kontrol sorunu)

`writeControlOutputs()` iki teker çıkışını birbirinden bağımsız olarak [-120, 250]
aralığına kırpıyor. Hız seçimi 250'ye çıkabildiği için en yüksek hızda direksiyon
payı kalmıyor:

| Taban PWM | Direksiyon | İstenen L/R | Uygulanan L/R | Kalan diferansiyel |
|---:|---:|---|---|---:|
| 150 | 100 | 250/50 | 250/50 | %100 |
| 200 | 100 | 300/100 | 250/100 | %75 |
| 250 | 100 | 350/150 | 250/150 | %50 |

T9/T10 test çıktısındaki `pwm=(250,-120)` bu kırpmayı gösteriyor. Öneri: farkı koruyan
doygunluk; taşan kısım karşı tekere aktarılır.

```cpp
if (outputPWML > MAX) { outputPWMR -= outputPWML - MAX; outputPWML = MAX; }
if (outputPWMR > MAX) { outputPWML -= outputPWMR - MAX; outputPWMR = MAX; }
// ardindan mevcut geri yon kirpmasi
```

Sonuç: robot virajda kendiliğinden yavaşlar, düzde seçili hızı korur. Eski 160 PWM
tavanının gerekçesi de buydu (commit `891367e`). Bu değişiklik için regresyon testi
eklenmeli.

### 3. Koşu kara kutusu (telemetri)

`controlMaxExecutionUs` ve `controlOverrunCount` RAM'de tutuluyor ama okunamıyor.
`ATLAS_1.4.3/TraceMode.ino` + `tools/dump_eeprom.ps1` EEPROM log altyapısı hazır.

- Koşu sırasında RAM halka tamponuna yaz (konum, linePWM, durum, döngü süresi);
  boş SRAM yaklaşık 1,6 KB.
- STOP sonrası EEPROM'a aktar. EEPROM yazımı yavaş (bayt başına ~3,3 ms); koşu
  sırasında yazılmamalı.
- Kesik, kavşak ve PD ayarı videodan değil veriden yapılır. Öncelik 1 maddeleri bu
  veriye dayanmalı.

### 4. Reset gerektirmeyen tekrar koşu

Normal STOP sonrası `disableRobot()` sonsuz döngüye giriyor; reset, yeniden kalibrasyon
ve hız seçimi gerekiyor, hız 150'ye dönüyor. Öneri:

- Normal MEBSTART STOP sonrası kalibrasyonu koruyup ARMED durumuna dön.
- Kalibrasyonu ve seçili hızı EEPROM'da sakla.
- Sensör hatası ve SW1+SW2 acil durdurması kilitli kalmaya devam etsin.
- `runInit()` tüm kontrol/stop durumlarını sıfırlamalı (`TEKNIK_INCELEME.md` notu).

## Öncelik 1 - performans

### 5. Döngü süresi

Her tarama 16 × 2 = 32 ADC dönüşümü yapıyor (MUX sonrası ilk okuma atılıyor).
1 MHz ADC saatinde bir dönüşüm 13 saat → yalnız ADC ≈ 416 µs; 750 µs hedefin
yarısından fazlası. Kalan yük ölçülmedi; döngünün hedefi aşıyor olması olası
(çıkarım, ölçüm gerekli; madde 3).

- `readADC()` bekleme döngüsünde her turda `micros()` çağırıyor; yineleme sayacıyla
  zaman aşımı daha ucuz.
- Örnekleme dönüşüm başladıktan 1,5 ADC saati sonra bitiyor. Bu noktadan sonra MUX'u
  sonraki sensöre geçirip kısa bir yerleşme beklemesi eklemek, atılan dönüşümü
  kaldırarak okuma sayısını 16'ya indirebilir. Sensör kaynak empedansı bilinmediği
  için siyah/beyaz dönüşümlü ölçümle doğrulanmadan uygulanmamalı.

### 6. Kontrol

- Viraj hız profili: taban PWM'i |hata| veya |linePWM| ile azalt (madde 2 kısmen sağlar).
- Arama/yeniden yakalama çıkışında taban PWM eğim sınırı: rampa yalnız kalkışta var;
  -120/+120 aramadan doğrudan 250'ye geçiş patinaj riski taşır.
- Türev filtresi: türev tek örnek farkı; hafif alçak geçiren filtre veya 2–4 örnek farkı.
- Hıza bağlı KP/KD: aynı katsayılar 150 ve 250 PWM'de aynı tepkiyi vermez.
- Pil gerilimi telafisi: ADC6/ADC7 aday, ancak bağlantı kart revizyonuna göre değişebilir
  (`DEBUG_NO_USB.md`); şema doğrulanmadan kullanılmamalı.

### 7. Hız seçimi geri bildirimi

ARMED'de seçili hız görünmüyor (yalnız LED1 flaşı). Mevcut `displayNumber()` ile kademe
LED'lerde gösterilebilir.

## Öncelik 2 - bakım

### 8. Açık durum makinesi

`RunControl.ino` 45+ global değişken içeriyor; `updatePeriod()` ≈ 230 satır. FOLLOW /
INTERSECTION_PASS / DASH_BRIDGE / CURVE_BRIDGE / SEARCH / STOPPING için tek `enum`
durum makinesi hata yüzeyini küçültür. Mevcut testler bu refaktörü güvenceye alacak
düzeyde.

### 9. Pist profili

Kesişim/köşe eşiklerinin çoğu pist1'e göre ayarlı (`5200`, `2600`, `8 ms` vb.). Bunlar
"pist profili" olarak gruplanmalı; aksi halde Robotex/MEB pistlerinde öngörülemeyen
davranış riski var.

### 10. Donanım watchdog'u

README yazılım tıkanma kontrolünün watchdog olmadığını belirtiyor. WDT eklenebilir;
ancak eski Nano bootloader'ı WDT reset sonrası sonsuz reset döngüsüne girebilir.
Önce kartın bootloader'ı doğrulanmalı.

### 11. Küçük temizlikler

- `tests/dash_gap_test.cpp:610`: negatif değer `x=-1.-1 mm` yazdırılıyor (gerçek -1.1 mm);
  yalnız çıktı hatası, test sonucunu etkilemiyor.
- `RunControl.ino` edge-hint bloğunda `edgeHintCount == 0 ||` koşulu gereksiz.
- `readGo()` ile `readStartIdle()` aynı işi yapıyor; `readReady()` kullanılmıyor.

## Önerilen sıra

1 → 2 → 3 → 4 masa başında yapılabilir, düşük risklidir. 5–6 madde 3'ün verisi olmadan
tahmine dayanır. 8, ilk saha verisinden sonra yapılmalı.
