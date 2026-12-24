#pragma once
#include <ArduinoJson.h>
#include "Automation.h"
#include "ControlLease.h"
#include <string>
#include <vector>

#ifndef AULABOT_CHIP_FAMILY
#define AULABOT_CHIP_FAMILY "ESP32"
#endif

#ifndef AULABOT_DEFAULT_BOARD_PROFILE_ID
#define AULABOT_DEFAULT_BOARD_PROFILE_ID "esp32-devkitc-v4"
#endif

// Versión del contrato de comandos; debe coincidir con PROTOCOL_VERSION de packages/schema.
constexpr int PROTOCOL_VERSION = 2;

struct PeripheralState {
    std::string id;
    std::string type;
    int signalPin = -1;
    int trigPin = -1;
    int echoPin = -1;
    int pwmChannel = -1;
    bool activeLow = false;
    bool internalPullup = false;
    unsigned long debounceMs = 50;
    bool stableButtonPressed = false;
    bool candidateButtonPressed = false;
    bool buttonStateInitialized = false;
    unsigned long buttonCandidateSinceMs = 0;
    bool actuatorOn = false;
    int servoAngle = 90;
    unsigned long servoTestUntilMs = 0;
    unsigned long buzzerUntilMs = 0;
    unsigned long outputGeneration = 0;
    unsigned long buzzerEffectGeneration = 0;
    unsigned long melodyNextNoteMs = 0;
    unsigned int melodyNoteIndex = 0;
    unsigned int buzzerFrequencyHz = 0;
    std::string melodyRtttl;
    bool hasReading = false;
    double reading = 0;
    double humidityPct = 0;
    bool booleanReading = false;
};

struct WifiNetwork {
    std::string ssid;
    int rssi = 0;
    bool secured = false;
};

struct DeviceState {
    std::string chipFamily = AULABOT_CHIP_FAMILY;
    std::string boardProfileId = AULABOT_DEFAULT_BOARD_PROFILE_ID;
    bool boardProfileStored = false;
    bool configLoaded = false;
    bool storageReady = false;
    bool safeMode = false;
    std::string resetReason = "unknown";
    // Tras un reinicio por brownout: circuito pausado y sin pulsos de servo hasta una orden explícita.
    bool powerProtection = false;
    std::string bootId;
    bool automationEnabled = false;
    std::vector<AutomationRule> automationRules;
    bool ledOn = false;
    bool stableButtonPressed = false;
    bool candidateButtonPressed = false;
    bool buttonStateInitialized = false;
    bool buttonActiveLow = true;
    bool ledActiveLow = false;
    bool buttonInternalPullup = true;
    int buttonPin = -1;
    int ledPin = -1;
    unsigned long debounceMs = 50;
    unsigned long buttonCandidateSinceMs = 0;
    std::string configJson;
    std::string configHash;
    std::string buttonId;
    std::string ledId;
    std::vector<PeripheralState> peripherals;
    bool sensorStreamEnabled = false;
    unsigned long sensorStreamPeriodMs = 1000;
    unsigned long nextSensorStreamMs = 0;
    unsigned long nextSensorSampleMs = 0;
    bool wifiEnabled = false;
    std::string wifiSsid;
    std::string wifiPassword;
    std::string pairingCode;
    std::string wifiStatus = "disabled";
    std::string wifiCurrentSsid;
    std::string wifiIp;
    std::string wifiError;
    std::string wifiScanStatus = "idle";
    std::string wifiScanError;
    bool wifiScanRequested = false;
    std::vector<WifiNetwork> wifiNetworks;
};

using PersistConfig = bool (*)(const std::string& configJson);
using PersistBoardProfile = bool (*)(const std::string& boardProfileId);
using FormatStorage = bool (*)();
using EnsurePairingCode = bool (*)(std::string& pairingCode);

bool boardProfileMatchesFamily(const std::string& boardProfileId, const std::string& chipFamily);
std::string sanitizeWifiSsid(const std::string& raw);

// Lógica pura (sin hardware, sin Arduino.h) del protocolo línea-JSON,
// para poder testearla en el PC. Ver docs/protocol-and-schema.md.
bool loadConfiguration(const std::string& configJson, DeviceState& state, std::string& errorCode);
void updateButtonState(DeviceState& state, bool pressed, unsigned long nowMs);
void updatePeripheralButtonState(DeviceState& state, PeripheralState& peripheral, bool pressed, unsigned long nowMs);
std::string sensorEventJson(const DeviceState& state);
// Evita el ciclo de reinicios: si el arranque viene de un brownout, no reanuda automatizaciones ni actuadores.
void applyBootPowerProtection(DeviceState& state);
void expireActuatorTests(DeviceState& state, unsigned long nowMs);

// `{"ok":false,"error":"busy","scope":...,"retryAfterMs":...}`; scope: control, automation, wifi_scan, device.
std::string busyError(const char* scope, unsigned long retryAfterMs = 0);
// Evento emitido al terminar el arranque para que la PWA detecte reinicios sin inferirlos por timeouts.
std::string bootEventJson(const DeviceState& state);

// Procesa una línea de comando y devuelve la línea de respuesta (sin '\n').
std::string handleCommand(
    const JsonDocument& request,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig,
    FormatStorage formatStorage,
    PersistBoardProfile persistBoardProfile
);
std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig = nullptr,
    FormatStorage formatStorage = nullptr,
    PersistBoardProfile persistBoardProfile = nullptr
);

bool isReadOnlyCommand(const std::string& command);

std::string dispatchProtocolCommand(
    const JsonDocument& request,
    DeviceState& state,
    ControlLease& controlLease,
    const std::string& owner,
    bool fromWifi,
    unsigned long nowMs,
    PersistConfig persistConfig = nullptr,
    FormatStorage formatStorage = nullptr,
    PersistBoardProfile persistBoardProfile = nullptr,
    EnsurePairingCode ensurePairingCode = nullptr
);
