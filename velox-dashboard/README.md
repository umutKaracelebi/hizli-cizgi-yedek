# VELOX Dashboard — ATLAS Rev 1.4.3 Super App (Team Turquoise)

**VELOX**, Ödemiş Ayhan Kökmen Fen Lisesi **Team Turquoise** ekibinin **ATLAS Rev 1.4.3** (ATmega328P-AU, 16× QRE1113GR, 2× BTN9960LV, Coreless 1023 + Emiş Türbini, MEBSTART) hızlı çizgi izleyen robotu için geliştirilmiş, **%100 çevrimdışı çalışabilen** (yarışma salonunda internet gerektirmez) test, USBasp EEPROM okuma, telemetri, 2B fizik simülasyonu ve pist stüdyosu uygulamasıdır.

## Hızlı Başlatma

Windows'ta tek tıkla başlatmak için `VELOX_BASLAT.bat` dosyasına çift tıklayın veya terminalden:

```bash
cd velox-dashboard
npm install
npm run build
npm run start
```

Geliştirme modunda (canlı yenileme):

```bash
npm run dev
```

Uygulama açılış adresi:
- Üretim modu (`npm run start` / `VELOX_BASLAT.bat`): `http://127.0.0.1:4321`
- Geliştirme modu (`npm run dev`): `http://localhost:5173` (API `127.0.0.1:4321`)

## Temel Modüller

1. **Pit Wall Özeti**: ATmega328P Flash / SRAM / 1024 B EEPROM bütçesi, koşu öncesi saha güvenlik kontrol listesi, aktif parametre denetimi ve üst çubukta **78M05 45 saniye ısınma koruma sayacı**.
2. **Donanım, USBasp & Parametre Yapılandırıcı**:
   - `avrdude -c usbasp -p m328p` ile bağlantı testi, tek tıkla 1024 B EEPROM okuma (`.bin`), EEPROM temizleme (`0xFF`) ve 1024 byte hex bellek haritası.
   - `ATLAS_Takim` tüm parametreleri (`KP`, `KD`, `BASE_VELOCITY_PWM`, `IMPELLER_PWM`, 27 Eylül kesikli çizgi/arama/kesişim sabitleri) için canlı güvenlik doğrulayıcısı (H3 direksiyon payı, türbin ≤215 sınırı), `avr-gcc` derleme ve USBasp yükleme.
   - Etkileşimli ATLAS pin haritası ve `TraceMode.ino` 0–7 ikili LED menü çözücüsü.
3. **16× QRE1113GR Sensör Barı**: Canlı/tekrar oynatmalı 16 kanal çubuk grafik (`0..255`), `MAX / MIN / TH` kalibrasyon çizgisi, `CAL_MIN_CONTRAST = 30` kanal sağlığı denetimi, ağırlıklı konum (`0..15000`) ve seri/CSV yapıştırma desteği.
4. **Motorlar, Tribün & Güç İzi (ADC6/7)**: BTN9960LV diferansiyel direksiyon payı hesaplayıcı + EEPROM Mod 4 tribün 4-kademe rampa pil voltaj çökmesi (sag) grafiği.
5. **İz Analizörü (Trace Analyzer)**: Aktif süre, çizgide/çizgi dışı metrikleri, **canlı KP/KD yeniden hesaplama**, yakınlaştırılabilir osiloskop, tespit edilen pikler tablosu (`Grafikte Gör` odaklama) ve CSV dışa aktarımı.
6. **Pist Haritası, 2B Fizik Simülatörü & Pist Stüdyosu**:
   - `pist1.pdf` vektörlerinden çıkarılmış gerçek **Pist 1 — Fibonacci (200×280 cm)** + **Fibonacci 2027 (200×200 cm)** + antrenman devreleri.
   - Gerçek `ATLAS_Takim/RunControl.ino` durum makinesiyle çalışan 2B diferansiyel fizik simülatörü, çoklu koşu XY karşılaştırması ve hız/hata renk haritası.
   - Yeni pistler için etkileşimli çizim tuvali + JSON içe/dışa aktarım (`data/tracks/*.json`).
7. **Tur Kronometresi & Saha Günlüğü**: Canlı saha kronometresi, tur gelişim grafiği, kalıcı koşu defteri (`data/laps.json`) ve CSV rapor.
