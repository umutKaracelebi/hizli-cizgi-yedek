/*
  gpt-v4.ino - ATLAS 1.4.x guvenli durus ve hizli kesik gecisi

  Bu sketch, kokteki ATLAS_Takim sketch'inden bagimsizdir; orijinal
  dosyalar degistirilmemistir.

  Stabilite iyilestirmeleri:
    - Baslangic/kalibrasyon butonlarinin birakilmasi beklenir.
    - Kesikli cizgi, keskin viraj kaybi ve kalici cizgi kaybi ayri ele alinir.
    - Yeniden yakalamada ard arda okuma ve merkez-band dogrulamasi kullanilir.
    - Cizgi yeniden bulunduigunda PD turev darbesi engellenir.
    - Genis kesismelerde/loop gecislerinde kisa sure duz gecis uygulanir.
    - Arama manevrasi sinirli, yerinde ve iki yonludur; robot ileri kacmaz.
    - Vakum PWM'i tum RUN dongusu boyunca acik olarak sabitlenir.

  Not: Asagidaki pist parametreleri fiziksel testlerle ayarlanabilir. Ilk
  yuklemede BASE_VELOCITY_PWM ve KP/KD degistirilmeden korunmustur.
*/

//  =============================
//  U S E R   P A R A M E T E R S
//  =============================

#define MOTOR_L_SIGN NOT_INVERTED  // left motor direction
#define MOTOR_R_SIGN NOT_INVERTED  // right motor direction

#define KP 0.05f  // proportional line-control coefficient
#define KD 0.35f  // derivative line-control coefficient

#define BASE_VELOCITY_PWM 150  // velocity selection base PWM
#define MIN_VELOCITY_PWM 60    // velocity selection min PWM
#define MAX_VELOCITY_PWM 250   // velocity selection max PWM
#define VELOCITY_PWM_STEP 10   // velocity selection PWM increment/decrement step

#define IMPELLER_PWM 200  // suction impeller fan PWM value

#define RUN_VELOCITY_RAMP_TIME_MS 150  // velocity term PWM rise time in milliseconds

//  =====================================
//  A D V A N C E D   P A R A M E T E R S
//  =====================================

const bool areMotorsEnabled = true;

// TIME
#define CONTROL_LOOP_PERIOD_US 750
// KD'nin referans ornekleme suresi. Gercek dt ile normalize edilir.
// v3.8'in gercek dongusu olculmedi; 1 ms muhafazakar baslangic referansidir.
#define DERIVATIVE_REFERENCE_US 1000UL
#define CONTROL_STALL_STOP_US 20000UL
#define START_IMPELLER_RAMP_TIME_MS 1000
#define STOP_BRAKE_TIME_MS 500
// PWM
#define CONTROL_MAX_PWM_FORWARD 250
#define CONTROL_MAX_PWM_BACKWARD (-120)

// OTHERS
#define SENSORS_THRESHOLD_PCT 50

//  =================================
//  T E A M   P A R A M E T E R L E R I
//  =================================
// MEBSTART sinyal teyit sureleri (gurultu/sacaklanma filtresi)
#define START_SIGNAL_CONFIRM_MS 60
#define STOP_SIGNAL_CONFIRM_MS 80
#define START_IDLE_CONFIRM_MS 50

// Cizgi geometrisi: 16 sensor * 1000 agirlik olceginde merkez.
#define LINE_CENTER_POSITION 7500

// Cizgi kaybi siniflandirmasi.
// Merkeze yakin ve dusuk direksiyonla kayip = kesikli cizgi/beyaz bosluk.
#define OFFLINE_DASH_CENTER_BAND 3500
#define OFFLINE_DASH_STEER_MAX 240

// Son guvenilir cizgi konumundan daha buyuk ani atlama; kesismede degilse
// yabanci/yan cizgi suphelidir ve PID'ye dogrudan verilmez. Pist1'deki keskin
// 90 derece kosede cizginin ilk ic kolu, sensor barinda merkezden yaklasik
// 5 sensor yana gorunebilir. Daha kucuk esik bu gecerli kolu reddedip
// robotun duz giderek koseyi kacirmasina ve sonra geri aramasina yol aciyordu.
// Esik, ilk kose kolunu kabul edecek en dar degerde tutulur; daha uzaktaki
// geri-donus/yabanci cizgi goruntuleri halen reddedilir.
#define LINE_POSITION_JUMP_REJECT_BAND 5200

// Kor devam pencereleri.
#define OFFLINE_GAP_BRIDGE_MS 15
// 150 PWM'de sahada dogrulanan kesik gecis suresi. Hiz arttikca ayni sabit
// sure robotu beyaz boslukta gereksiz uzak tasir ve ilk siyah parcayi asma
// riski dogurur; RunControl bu degeri hizla ters orantili olarak kisaltir.
#define OFFLINE_DASH_BRIDGE_MS 120
#define OFFLINE_DASH_BRIDGE_REFERENCE_PWM 150
#define OFFLINE_DASH_BRIDGE_MIN_MS 60
// Yalniz guvenilir duz giriste secili hiz korunur; boslukta hizlanilmaz.
// Belirsiz giris eski 160 PWM ust sinirina doner. Fiziksel saha teyidi gerekir.
#define OFFLINE_DASH_FALLBACK_MAX_PWM 160
#define OFFLINE_FAST_CENTER_BAND 1500
#define OFFLINE_FAST_STEER_MAX 100
#define OFFLINE_FAST_STABLE_MS 20
// Duz kesikte son PID duzeltmesini yalnizca hafifce koru. Daha yuksek bir
// deger kesiklerde yon hatasini biriktirebilir; sifir ise normal takipteki
// yeniden yakalamayi gereksiz sertlestirir.
#define OFFLINE_DASH_HOLD_STEER_MAX 8

// Yeniden yakalama filtresi.
#define OFFLINE_DASH_REACQUIRE_BAND 4500
#define OFFLINE_MIN_CONFIRM_LOOPS 3
#define OFFLINE_REACQUIRE_CONSISTENCY_BAND 1800

// Kopru sonunda cizgi yoksa uygulanacak sinirli, iki yonlu arama.
#define OFFLINE_SEARCH_PWM 120
#define OFFLINE_SEARCH_PHASE_MS 250

// Cizgi tamamen kaybolursa: arama yerinde yapildigi icin ileri kacmadan
// daha toleransli bir sure beklenir, ardindan kontrollu durus baslar.
#define OFFLINE_FAILSAFE_MS 1200

// Genis kesismelerde veya loop girisindeki dik cakismada PID yerine duz gecis.
#define INTERSECTION_CONFIRM_LOOPS 2
// Giriste cizgi goruntusu bozulurken pivotu engellemek icin zorunlu en kisa
// duz ilerleme. Kucuk dikdortgen loopun keskin kosesi bu sure dolmadan net
// kenarda gorunurse, asagidaki erken-serbest-birakma esigi devreye girer.
#define INTERSECTION_ENTRY_STRAIGHT_MIN_MS 50
// Guvenlik siniri: cikis cizgisi gorulmezse robot sonsuza kadar duz gitmez.
#define INTERSECTION_ENTRY_STRAIGHT_MAX_MS 120
// Minimum sure sonrasinda cizgi bu kadar yana kayarsa loopun normal donusu
// gelmistir; PID hemen tekrar serbest birakilir.
#define INTERSECTION_TURN_RELEASE_ERROR 1800
#define INTERSECTION_TURN_MAX_ACTIVE_SENSORS 4
// Pist1'de isaretlenen kucuk loopta 50 ms duz kilit, sol-alt giristeki 90
// derece donusu kacirabilecek kadar uzundur. Cizgi en az 8 ms sonra barin
// kenarinda dar ve belirgin gorulurse bu gercek donus koludur; kilidi erken
// birak. Daha merkezde/genis goruntuler kesisim cikisi olarak kilitli kalir.
#define INTERSECTION_EARLY_TURN_RELEASE_MIN_MS 8
#define INTERSECTION_EARLY_TURN_RELEASE_ERROR 2600
// Ayni kesismedeki genis goruntunun hemen tekrar duz-kilit baslatmasini
// engelle. Sonrasinda kesintisiz dar/normal cizgi gorulurse tekrar silahlan;
// sabit 500 ms kilit, isaretli kucuk loopun yakin ikinci kesisimini kacirir.
#define INTERSECTION_REARM_GUARD_MS 40
#define INTERSECTION_REARM_STABLE_MS 35
#define INTERSECTION_REARM_MAX_ACTIVE_SENSORS 6

// Kalibrasyon kapisi: her sensorde (max-min) en az bu kadar olmali (0..255 olcek)
#define CAL_MIN_CONTRAST 30

//  =====================================================
//  G L O B A L   V A R I A B L E S  /  C O N S T A N T S
//  =====================================================

// sensors
#define TOTAL_SENSORS 16
byte sensorValues[TOTAL_SENSORS];
byte activeSensorsCount = 0;
bool invertSensorReads = false;
byte ADC6_value;
byte ADC7_value;

// time
unsigned long currentTime;
extern bool sensorReadFault;

void setup() {
  cli();  // disable global interrupts

  UIInit();
  sensorsInit();
  motorsInit();

  sei();  // enable global interrupts

  bootAnimation();  // boot display animation

  //  ===================
  //  I D L E   S T A T E
  //  ===================

  while (!readButton_1() && !readButton_2()) ;

  // SW2 = siyah cizgi / beyaz zemin, SW1 = beyaz cizgi modu.
  invertSensorReads = readButton_2();

  // Secim butonu basili kalirsa kalibrasyon dongusunun aninda bitmesini onle.
  while (readButton_1() || readButton_2()) delay(10);
  delay(150);

  calibrateSensors();

  waitForValidCalibration();

  // Kalibrasyonu bitiren butonun sonraki asamaya tasinmasini engelle.
  while (readButton_1() || readButton_2()) delay(10);
  delay(200);

  run();
}

void loop() {
}

void waitForValidCalibration() {
  // Gecersiz kalibrasyonla otomatik veya uzun-basma bypass YOK.
  // Bitirme butonunun yeni bir kalibrasyon baslatmasini da engelle.
  while (readButton_1() || readButton_2()) delay(10);
  while (!calibrationValid() || sensorReadFault) {
    const bool blink = (millis() / 250UL) % 2;
    setLED_0(blink);
    setLED_1(blink);
    if (readButton_1() || readButton_2()) {
      while (readButton_1() || readButton_2()) delay(10);
      sensorsInit();
      calibrateSensors();
      while (readButton_1() || readButton_2()) delay(10);
    }
    delay(10);
  }
  setLEDS(0);
}
