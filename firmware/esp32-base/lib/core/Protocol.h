#pragma once
#include <string>

struct DeviceState {
    std::string chipFamily = "ESP32";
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
};

using PersistConfig = bool (*)(const std::string& configJson);
using FormatStorage = bool (*)();

// Lógica pura (sin hardware, sin Arduino.h) del protocolo línea-JSON,
// para poder testearla en el PC. Ver docs/protocol-and-schema.md.
bool loadConfiguration(const std::string& configJson, DeviceState& state, std::string& errorCode);
void updateButtonState(DeviceState& state, bool pressed, unsigned long nowMs);

// Procesa una línea de comando y devuelve la línea de respuesta (sin '\n').
std::string handleCommand(
    const std::string& line,
    DeviceState& state,
    unsigned long nowMs,
    PersistConfig persistConfig = nullptr,
    FormatStorage formatStorage = nullptr
);
