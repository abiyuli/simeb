/* =====================================================================
   nodo_fisio.ino — Firmware de los 3 nodos ESP32-C3 SuperMini (Grupo 3)
   Monitor de ejercicio terapéutico · Instrumentación Biomédica · v2

   ESTE ARCHIVO ES PARA EL NODO ANTEBRAZO. Ya viene configurado:
   ábranlo, conecten la placa ANTEBRAZO y súbanlo sin cambiar nada.

   Qué hace cada nodo:
     - Lee su MPU-6050 a 100 Hz y calcula la inclinación de su segmento en el
       plano sagital con un filtro complementario, más la velocidad angular.
     - El nodo PECHO además lee la salida ENV del MyoWare 2.0 a 1 kHz y
       envía el promedio de cada bloque de 20 ms.
     - Envía todo por BLE a 50 Hz en paquetes de 8 bytes, con el formato
       que espera la página web (js/ble-source.js).
     - El nodo PECHO hace sonar el buzzer SOLO ante fallas técnicas: IMU sin
       respuesta, MyoWare desconectado, batería baja o pérdida de BLE > 3 s.

   Arduino IDE: placa "ESP32C3 Dev Module", Herramientas → USB CDC On Boot: Enabled.
   Paquete de placas: "esp32 by Espressif Systems", serie 2.0.x.
   No necesita librerías extra (usa Wire y la BLE que trae el paquete esp32).

   Cambios respecto a v1: velocidad I2C configurable (cables largos en
   protoboard), salida para el Plotter Serie, pitido del buzzer sin bloquear
   la lectura de sensores, alarma si se suelta el cable del MyoWare, y buzzer
   con LEDC directo (v2.1: sin el aviso "LEDC is not initialized").
   ===================================================================== */

// ========== 1) ELEGIR EL NODO (cambiar solo esta línea) ==========
#define NODO 3          // YA CONFIGURADO: este archivo es solo para el nodo ANTEBRAZO. No cambiar.

// ========== 2) PINES (según la PCB: LED en A0/GPIO0, buzzer en GPIO10) ==========
#define PIN_SDA     8    // SDA del MPU-6050
#define PIN_SCL     9    // SCL del MPU-6050
#define PIN_LED     0    // LED rojo de estado, pin A0 = GPIO0 de la PCB (solo nodo PECHO)
#define PIN_BUZZER  10   // base del 2N2222A a través de 1 kΩ, GPIO10 de la PCB (solo nodo PECHO)
#define PIN_EMG     3    // salida ENV del MyoWare 2.0 (solo nodo PECHO)
#define PIN_BAT     4    // divisor 100 kΩ / 100 kΩ de la batería (cuando lo agreguen)

// ========== 3) OPCIONES ==========
#define HAY_DIVISOR_BATERIA   0        // 1 si conectaron el divisor 100k/100k a PIN_BAT; 0 si no (protoboard con USB)
#define FRECUENCIA_BUZZER     2700     // Hz. El buzzer es PASIVO: necesita un tono
#define ALFA                  0.98f    // filtro complementario: 98 % giroscopio, 2 % acelerómetro
#define I2C_HZ                400000   // bajar a 100000 si usan cables de más de 20 cm hasta el MPU-6050
#define SALIDA_PLOTTER        1        // 1 = formato para el Plotter Serie; 0 = texto para el Monitor Serie
#define EMG_UMBRAL_CABLE_MV   3        // envolvente ≤ 3 mV por 2 s = cable del MyoWare suelto
#define ALARMA_MYOWARE        1        // 0 = no pitar si falta el MyoWare (pruebas solo con el IMU)

// ---------------------------------------------------------------------
#include <Wire.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

#if NODO == 1
  #define NOMBRE_BLE "FISIO-PECHO"
  #define TIENE_EMG 1
  #define TIENE_BUZZER 1
  #define TIENE_LED 1
#elif NODO == 2
  #define NOMBRE_BLE "FISIO-BRAZO"
  #define TIENE_EMG 0
  #define TIENE_BUZZER 0
  #define TIENE_LED 0
#elif NODO == 3
  #define NOMBRE_BLE "FISIO-ANTEBRAZO"
  #define TIENE_EMG 0
  #define TIENE_BUZZER 0
  #define TIENE_LED 0
#else
  #error "NODO debe ser 1, 2 o 3"
#endif

void led(bool on);
void buzzer(bool on);

// UUID del contrato con la página web (js/ble-source.js). NO CAMBIAR.
#define UUID_SERVICIO "edc935ae-0ca3-4cab-8871-14f9cf71d908"
#define UUID_DATOS    "b82b6049-dd55-441f-a1ca-6e06d60a89f3"

// ---------- MPU-6050 ----------
const uint8_t MPU = 0x68;           // AD0 a GND o sin conectar
const float GYRO_LSB = 65.5f;       // ±500 °/s → 65,5 cuentas por °/s
bool imuOk = false;
float biasGy = 0;                   // offset del giroscopio (se mide al encender)
float pitch = 0, gyroY = 0;         // inclinación (°) y velocidad (°/s) del segmento
uint32_t tImu = 0;

// ---------- EMG ----------
uint32_t emgSuma = 0; uint16_t emgN = 0; uint16_t envMv = 0xFFFF;
uint32_t tEmgBajo = 0; bool emgOk = true;

// ---------- Batería ----------
uint8_t bateria = 100; bool batBaja = false;

// ---------- BLE ----------
BLECharacteristic *chDatos = nullptr, *chBateria = nullptr;
volatile bool conectado = false;
bool yaSeConecto = false;
uint32_t tDesconexion = 0;
uint8_t secuencia = 0;

class Callbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *s) override { conectado = true; yaSeConecto = true; }
  void onDisconnect(BLEServer *s) override {
    conectado = false; tDesconexion = millis();
    BLEDevice::startAdvertising();          // vuelve a anunciarse para reconectar
  }
};

// ---------- utilidades ----------
float envolver(float a) { while (a > 180) a -= 360; while (a <= -180) a += 360; return a; }

bool mpuEscribir(uint8_t reg, uint8_t val) {
  Wire.beginTransmission(MPU); Wire.write(reg); Wire.write(val);
  return Wire.endTransmission() == 0;
}

bool mpuLeer(int16_t &ax, int16_t &ay, int16_t &az, int16_t &gy) {
  Wire.beginTransmission(MPU); Wire.write(0x3B);              // primer registro de datos
  if (Wire.endTransmission(false) != 0) return false;
  if (Wire.requestFrom(MPU, (uint8_t)14) != 14) return false;
  uint8_t b[14]; for (int i = 0; i < 14; i++) b[i] = Wire.read();
  ax = (b[0] << 8) | b[1]; ay = (b[2] << 8) | b[3]; az = (b[4] << 8) | b[5];
  gy = (b[10] << 8) | b[11];                                  // giroscopio, eje Y
  return true;
}

bool mpuIniciar() {
  if (!mpuEscribir(0x6B, 0x00)) return false;     // despertar (sale del modo sleep)
  mpuEscribir(0x1A, 0x03);                        // FILTRO 1: pasa bajos interno del MPU, ~44 Hz
  mpuEscribir(0x1B, 0x08);                        // giroscopio ±500 °/s
  mpuEscribir(0x1C, 0x08);                        // acelerómetro ±4 g
  delay(50);
  // FILTRO 2: offset del giroscopio. El nodo debe estar QUIETO 2 s después de encender
  // (el LED parpadea rápido en el nodo PECHO mientras tanto).
  float suma = 0; int n = 0; int16_t ax, ay, az, gy;
  for (int i = 0; i < 200; i++) {
    if (mpuLeer(ax, ay, az, gy)) { suma += gy; n++; }
    led((i / 10) % 2); delay(5);
  }
  if (n < 150) return false;
  biasGy = suma / n;
  if (mpuLeer(ax, ay, az, gy)) pitch = atan2f(-(float)ax, (float)az) * 57.29578f;
  tImu = micros();
  return true;
}

// FILTRO 3: filtro complementario.
// Inclinación en el plano sagital = rotación alrededor del eje Y del módulo.
// Montaje: eje X del módulo a lo largo del segmento (hacia la mano),
// eje Y hacia afuera del brazo, igual en brazo y antebrazo.
void mpuActualizar() {
  int16_t ax, ay, az, gy;
  if (!mpuLeer(ax, ay, az, gy)) { imuOk = false; return; }
  imuOk = true;
  uint32_t ahora = micros();
  float dt = (ahora - tImu) / 1e6f; tImu = ahora;
  if (dt <= 0 || dt > 0.2f) dt = 0.01f;
  gyroY = (gy - biasGy) / GYRO_LSB;                         // °/s sin offset
  float pAcc = atan2f(-(float)ax, (float)az) * 57.29578f;   // inclinación según la gravedad
  float pred = envolver(pitch + gyroY * dt);                // inclinación según el giroscopio
  pitch = envolver(pred + (1.0f - ALFA) * envolver(pAcc - pred));
}

void leerBateria() {
#if HAY_DIVISOR_BATERIA
  uint32_t mv = analogReadMilliVolts(PIN_BAT) * 2;          // divisor 1:2
  int pct = map(constrain(mv, 3300, 4200), 3300, 4200, 0, 100);
  bateria = pct; batBaja = pct < 20;
  if (chBateria) { chBateria->setValue(&bateria, 1); if (conectado) chBateria->notify(); }
#endif
}

// El buzzer es PASIVO: se le da una onda cuadrada de FRECUENCIA_BUZZER con el periférico LEDC.
// (No se usa tone(): en el paquete 2.0.x imprime "ledc: LEDC is not initialized".)
#define CANAL_BUZZER 0
void buzzerIniciar() {
#if TIENE_BUZZER
  #if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(PIN_BUZZER, FRECUENCIA_BUZZER, 8);
  ledcWrite(PIN_BUZZER, 0);
  #else
  ledcSetup(CANAL_BUZZER, FRECUENCIA_BUZZER, 8);
  ledcAttachPin(PIN_BUZZER, CANAL_BUZZER);
  ledcWrite(CANAL_BUZZER, 0);
  #endif
#endif
}

void buzzer(bool on) {               // 2N2222A: onda cuadrada en la base = suena
#if TIENE_BUZZER
  #if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(PIN_BUZZER, on ? 128 : 0);
  #else
  ledcWrite(CANAL_BUZZER, on ? 128 : 0);   // 128/255 = 50 % de ciclo útil
  #endif
#endif
}

void led(bool on) {
#if TIENE_LED
  digitalWrite(PIN_LED, on ? HIGH : LOW);
#endif
}

// ---------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
#if TIENE_LED
  pinMode(PIN_LED, OUTPUT); led(false);
#endif
  buzzerIniciar();
  analogReadResolution(12);

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(I2C_HZ);
  imuOk = mpuIniciar();
  Serial.printf("[%s] MPU-6050 %s\n", NOMBRE_BLE, imuOk ? "OK" : "NO RESPONDE: revisar cables SDA/SCL/VCC/GND");

  BLEDevice::init(NOMBRE_BLE);
  BLEServer *srv = BLEDevice::createServer();
  srv->setCallbacks(new Callbacks());
  BLEService *svc = srv->createService(UUID_SERVICIO);
  chDatos = svc->createCharacteristic(UUID_DATOS, BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  chDatos->addDescriptor(new BLE2902());
  svc->start();
#if HAY_DIVISOR_BATERIA
  BLEService *svcBat = srv->createService(BLEUUID((uint16_t)0x180F));
  chBateria = svcBat->createCharacteristic(BLEUUID((uint16_t)0x2A19), BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY);
  chBateria->addDescriptor(new BLE2902());
  svcBat->start();
#endif
  BLEAdvertising *adv = BLEDevice::getAdvertising();
  adv->addServiceUUID(UUID_SERVICIO);
  adv->setScanResponse(true);
  BLEDevice::startAdvertising();
  leerBateria();
  Serial.printf("[%s] Anunciándose por BLE. Abran la página y conecten.\n", NOMBRE_BLE);
}

void loop() {
  static uint32_t tMs = 0, t10 = 0, t20 = 0, tSeg = 0, tPrint = 0, tReintento = 0, tFinPitido = 0;
  uint32_t ms = millis();

#if TIENE_EMG
  // 1 kHz: leer la envolvente del MyoWare y acumular
  if (ms != tMs) { tMs = ms; emgSuma += analogReadMilliVolts(PIN_EMG); emgN++; }
#endif

  // 100 Hz: IMU
  if (ms - t10 >= 10) {
    t10 = ms;
    if (imuOk) mpuActualizar();
    else if (ms - tReintento > 1000) { tReintento = ms; imuOk = mpuIniciar(); }
  }

  // 50 Hz: armar y enviar el paquete de 8 bytes
  if (ms - t20 >= 20) {
    t20 = ms;
#if TIENE_EMG
    // FILTRO 4: promedio de bloque de 20 ms (~20 lecturas) = pasa bajos que quita el ruido del ADC
    envMv = emgN ? (uint16_t)min<uint32_t>(emgSuma / emgN, 0xFFFE) : 0;
    emgSuma = 0; emgN = 0;
    if (envMv > EMG_UMBRAL_CABLE_MV) tEmgBajo = ms;   // con electrodos puestos la envolvente nunca es 0
    emgOk = (ms - tEmgBajo) < 2000;
#endif
    uint8_t p[8];
    int16_t p100 = (int16_t)lroundf(pitch * 100.0f);
    int16_t g10 = (int16_t)constrain(lroundf(gyroY * 10.0f), -32767, 32767);
    p[0] = secuencia++;                                         // [0] secuencia
    p[1] = (imuOk ? 1 : 0) | (TIENE_EMG && emgOk ? 2 : 0) | (batBaja ? 4 : 0);   // [1] estado
    p[2] = p100 & 0xFF; p[3] = p100 >> 8;                       // [2..3] inclinación ×100
    p[4] = g10 & 0xFF;  p[5] = g10 >> 8;                        // [4..5] velocidad ×10
    p[6] = envMv & 0xFF; p[7] = envMv >> 8;                     // [6..7] envolvente mV (0xFFFF = no tiene)
    if (conectado) { chDatos->setValue(p, 8); chDatos->notify(); }
  }

  // 1 Hz: batería y buzzer (pitido de 200 ms cada segundo mientras haya una falla)
  if (ms - tSeg >= 1000) {
    tSeg = ms;
    if (ms % 10000 < 1000) leerBateria();
    bool perdidaBle = yaSeConecto && !conectado && (ms - tDesconexion > 3000);
    bool falla = !imuOk || batBaja || perdidaBle || (TIENE_EMG && ALARMA_MYOWARE && !emgOk);
    if (falla) { buzzer(true); tFinPitido = ms + 200; }
  }
  if (tFinPitido && (int32_t)(ms - tFinPitido) >= 0) { buzzer(false); tFinPitido = 0; }   // sin delay(): no frena los sensores

  // LED: fijo = conectado; parpadeo lento = esperando conexión
  led(conectado || (ms / 500) % 2);

  // Salida por USB para probar sin la página (5 veces por segundo)
  if (ms - tPrint >= 200) {
    tPrint = ms;
#if SALIDA_PLOTTER
    Serial.printf("inclinacion:%.1f,velocidad:%.1f", pitch, gyroY);
  #if TIENE_EMG
    Serial.printf(",envolvente_mV:%u", envMv);
  #endif
    Serial.println();
#else
    Serial.printf("IMU:%s  inclinacion=%7.1f°  vel=%7.1f°/s", imuOk ? "OK" : "FALLA", pitch, gyroY);
  #if TIENE_EMG
    Serial.printf("  envolvente=%4u mV  MyoWare:%s", envMv, emgOk ? "OK" : "SIN SEÑAL");
  #endif
    Serial.printf("  BLE:%s\n", conectado ? "conectado" : "esperando");
#endif
  }
}
