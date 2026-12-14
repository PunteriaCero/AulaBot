#pragma once
#include <string>
#include <vector>

#ifndef AULABOT_CHIP_FAMILY
#define AULABOT_CHIP_FAMILY "ESP32"
#endif

#ifndef AULABOT_DEFAULT_BOARD_PROFILE_ID
#define AULABOT_DEFAULT_BOARD_PROFILE_ID "esp32-devkitc-v4"
#endif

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
    bool hasReading = false;
    double reading = 0;
    double humidityPct = 0;
    bool booleanReading = false;
};

struct DeviceState {
    std::string chipFamily = AULABOT_CHIP_FAMILY;
    std::string boardProfileId = AULABOT_DEFAULT_BOARD_PROFILE_ID;
    bool boardProfileStored = false;
    bool configLoaded = false;
    bool storageReady = false;
    bool safeMode = false;
    bool automationEnabled = false;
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
};

using PersistConfig = bool (*)(const std::string& configJson);
using PersistBoardProfile = bool (*)(const std::string& boardProfileId);
using FormatStorage = bool (*)();

bool boardProfileMatchesFamily(const std::string& boardProfileId, const std::string& chipFamily);

// Lógica pura (sin hardware, sin Arduino.h) del protocolo línea-JSON,
// para poder testearla en el PC. Ver docs/protocol-and-schema.md.
bool loadConfiguration(const std::string& configJson, DeviceState& state, std::string& errorCode);
void updateButtonState(DeviceState& state, bool pressed, unsigned long nowMs);
void updatePeripheralButtonState(DeviceState& state, PeripheralState& peripheral, bool pressed, unsigned long nowMs);
std::string sensorEventJson(const DeviceState& state);
void expireActuatorTests(DeviceState& state, unsigned long nowMs);

// Procesa una línea de comando y devuelve la línea de respuesta (sin '\n').
std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig = nullptr,
    FormatStorage formatStorage = nullptr,
    PersistBoardProfile persistBoardProfile = nullptr
);
