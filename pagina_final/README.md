# Frontend: Monitor de Ejercicio Terapéutico (Grupo 3)

Página web para el fisioterapeuta. Muestra en tiempo real el ECG y la FC (HealthyPi 5), la envolvente sEMG del bíceps (MyoWare 2.0) y el ángulo y la velocidad angular del codo (3 IMU), y genera alertas. No guarda datos entre sesiones.

## Cómo abrirla

Versión final: **solo datos reales por Bluetooth (BLE)**, sin modo simulado. Web Bluetooth necesita `https://` o `http://localhost`. Desde esta carpeta:
  ```
  python -m http.server 8000
  ```
  y abrir `http://localhost:8000` en Chrome o Edge. También se puede publicar gratis en GitHub Pages (ya da https). No funciona en iPhone (Safari) ni en Firefox.

Usuario de prueba: `fisio` / `1234` (sin servidor, en `js/common.js`). La ficha del paciente tiene el botón **Cargar paciente de ejemplo** para llenarla rápido.

`prueba_ble.html` es una página aparte para comprobar cada equipo por separado (paquetes por segundo, estado del IMU y del MyoWare, ECG y FC).

## Arquitectura (Avance 6)

| Dispositivo | Qué envía | Conexión |
|---|---|---|
| HealthyPi 5 (firmware original) | ECG (MAX30001, 125 Hz) y FC (intervalo R-R) | BLE propio |
| Nodo central (pecho), ESP32-C3 SuperMini en la PCB, LiPo 2500 mAh compartida con el HealthyPi 5 | IMU de pecho (postura de referencia) + envolvente del MyoWare 2.0 (bíceps, por cable) | BLE propio |
| Brazalete de brazo: ESP32-C3, LiPo 500 mAh, módulo de carga, XL63000 | IMU de brazo | BLE propio |
| Brazalete de antebrazo: ESP32-C3, LiPo 500 mAh, módulo de carga, XL63000 | IMU de antebrazo | BLE propio |

La página abre **4 conexiones BLE independientes**, una por equipo (Chrome pide un clic por cada uno). Si el MyoWare cambia de nodo, se cambia `DEVICES` en `js/common.js` y `TIENE_EMG` en el firmware.

## Estructura

```
index.html            Una sola página; cada pantalla es una <section class="view">
css/styles.css        Estilos (modo claro y oscuro)
js/common.js          Dispositivos, estado (sessionStorage), router, límites de FC, ángulo del codo
js/charts.js          Gráfica en tiempo real (canvas, sin librerías) y medidor de ángulo
js/ble-source.js      Recepción por Web Bluetooth (HealthyPi 5 y nodos ESP32-C3)
js/filters.js         Filtros del ECG: pasa altos 0,5 Hz, notch 60 Hz, pasa bajos 40 Hz
js/data-source.js     Conexión de los 4 equipos; calcula ángulo, velocidad y amplitud sEMG
js/views/*.js         Lógica de cada pantalla
js/app.js             Arranque
```

## Pantallas

0. **Login** (usuario de prueba) y **Paciente**: ficha básica; la edad alimenta la alarma de FC. No se guarda.
1. **Conexión**: 4 tarjetas (BLE), batería, estado de cada sensor y vista previa de ECG, envolvente y ángulo.
2. **Calibración** (paciente sentado, relajado y quieto):
   1. Postura e IMU: se ingresa el ángulo del codo medido con goniómetro y se toman 5 s de referencia. El IMU del pecho verifica que la postura esté estable; si hay movimiento, pide repetir.
   2. sEMG en reposo: amplitud de la envolvente en reposo (mV).
   3. FC de reposo: promedio de 30 s o ingreso manual.
   - Opcional: **validación con goniómetro** en 0°, 45° y 90° (exigencia 5, error ≤ ±10°).
3. **Monitoreo**: FC, envolvente sEMG (y veces sobre el reposo), ángulo del codo con ROM, velocidad angular y repeticiones. El inicio está **bloqueado** hasta conectar los 4 equipos y completar la calibración (exigencia 8).
4. **Resumen**: valores de la sesión, validación y alertas. No se guarda.
5. **Ajustes**: umbrales de alerta.

## Gráficas: ejes y unidades

Todas las gráficas (Conexión, Monitoreo y Resumen) tienen eje de tiempo en segundos (o minutos en el Resumen), eje vertical con valores y el nombre de la magnitud con su unidad: ECG en mV (cuadrícula menor de 0,2 s, como el papel de ECG), envolvente sEMG en mV, ángulo del codo en ° y FC en lpm. El código de los ejes está en `js/charts.js` (`drawAxes`).

**ECG real en mV:** el HealthyPi 5 envía cuentas del ADC del MAX30001. Para verlas en mV, poner en `js/ble-source.js` la ganancia del canal ECG configurada en el firmware (`ECG_GAIN` = 20, 40, 80 o 160 V/V). Se usa V (mV) = cuentas × 1000 / (2^17 × ganancia). Mientras `ECG_GAIN` sea `null`, el eje dice "cuentas ADC".

## Alertas (exigencia 6)

Solo en la página (visual y sonora), revisadas cada 500 ms:
- FC mayor al límite: FC de reposo + 20 lpm o 80 % de la FCmáx estimada (220 − edad; con betabloqueadores 164 − 0,7·edad), lo que ocurra primero. Fuente: Billinger et al., *Stroke*, 2014 (AHA/ASA).
- FC menor a la mínima configurada.
- Sensor desconectado: un canal sin datos por más de 3 s o el nodo reporta falla.
- Pérdida de conexión BLE de cualquier equipo.
- Batería menor a 20 %.

La envolvente sEMG se muestra solo como dato. El **buzzer** del dispositivo no lo controla la página: lo activa el propio ESP32-C3 ante fallas técnicas, para no alarmar al paciente.

## Convención del ángulo del codo

0° = extensión completa; positivo = flexión (hasta 150°). Cada nodo envía la inclinación de su segmento en el plano sagital; la página calcula:

```
ángulo = (pitch_antebrazo − pitch_brazo) − referencia_calibración + ángulo_goniómetro
velocidad = gyro_antebrazo − gyro_brazo     (+ flexión, − extensión)
```

## Contrato de datos BLE

### HealthyPi 5 (firmware original; UUID de ProtoCentral OpenView, licencia MIT)

| Señal | Servicio | Característica | Formato |
|---|---|---|---|
| ECG | `00001122-0000-1000-8000-00805f9b34fb` | `00001424-0000-1000-8000-00805f9b34fb` | N muestras int32 little-endian, 125 Hz (cuentas del ADC) |
| FC | Heart Rate `0x180D` | `0x2A37` | FC en el byte 1 |
| Batería | `0x180F` (si existe) | `0x2A19` | % |

### Nodos ESP32-C3 (propuesta: el firmware debe respetarla)

- Nombres BLE: `FISIO-PECHO`, `FISIO-BRAZO`, `FISIO-ANTEBRAZO`
- Servicio: `edc935ae-0ca3-4cab-8871-14f9cf71d908`
- Característica de datos (notify): `b82b6049-dd55-441f-a1ca-6e06d60a89f3`
- Cada notificación trae 1 o más paquetes de 8 bytes, little-endian, a 50 Hz:

| Bytes | Tipo | Contenido |
|---|---|---|
| 0 | uint8 | número de secuencia |
| 1 | uint8 | flags: bit0 IMU OK, bit1 MyoWare OK, bit2 batería baja |
| 2–3 | int16 | inclinación del segmento × 100 (0,01°) |
| 4–5 | int16 | velocidad angular × 10 (0,1 °/s) |
| 6–7 | uint16 | envolvente sEMG en mV (`0xFFFF` si el nodo no tiene MyoWare) |

- El ESP32-C3 lee la salida ENV a ≥ 1 kHz y envía el promedio de cada 20 ms (gráfica a 50 Hz, exigencia 3).
- Batería: servicio estándar `0x180F` / `0x2A19`.

## Pendiente

- Cargar el firmware `firmware/nodo_fisio/nodo_fisio.ino` en los 3 ESP32-C3 SuperMini cuando lleguen (ya cumple este contrato).
- Si al flexionar el codo el ángulo baja: Ajustes → "Invertir sentido del ángulo del codo".
- Confirmar con el HealthyPi 5 real la escala del ECG (hoy se grafica en cuentas del ADC con autoescala).
- Login real con backend.
