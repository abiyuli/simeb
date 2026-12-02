# simeb
Pagina web y firmware de monitor de ejercicio terapéutico del miembro superior post-ACV.
Instrumentación Biomédica (C0688) · UPCH · 2026-2

## Contenido
- `pagina_final/` — página web para el fisioterapeuta (HTML, CSS y JavaScript). Recibe los datos por Bluetooth (Web Bluetooth) del HealthyPi 5 y de los 3 nodos ESP32-C3.
- `firmware/nodo_pecho/` — ESP32-C3 del pecho: IMU, MyoWare 2.0, LED y buzzer.
- `firmware/nodo_brazo/` — ESP32-C3 del brazalete de brazo: IMU.
- `firmware/nodo_antebrazo/` — ESP32-C3 del brazalete de antebrazo: IMU.

## Cómo usar la página
1. En la carpeta `pagina_final` ejecutar: `python -m http.server 8000`
2. Abrir `http://localhost:8000` en Google Chrome o Edge (PC o Android).

## Cómo cargar el firmware
Arduino IDE 2 · paquete "esp32 by Espressif Systems" 2.0.17 · placa "ESP32C3 Dev Module" · USB CDC On Boot: Enabled.
Abrir el `.ino` de cada nodo y subirlo a su placa.
