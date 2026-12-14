#include <Arduino.h>
#include <LittleFS.h>
#include "Protocol.h"

#ifndef AULABOT_CHIP_FAMILY
#define AULABOT_CHIP_FAMILY "ESP32"
#endif

static DeviceState state;
static String rx;
static bool fsReady = false;
static bool lineTooLarge = false;
static constexpr size_t MAX_LINE_BYTES = 17024;
static constexpr size_t MAX_CONFIG_BYTES = 16 * 1024;

static bool persistConfig(const std::string& configJson) {
    if (!fsReady || configJson.size() > MAX_CONFIG_BYTES) return false;

    File temp = LittleFS.open("/config.tmp", FILE_WRITE);
    if (!temp) return false;
    const size_t written = temp.write(
        reinterpret_cast<const uint8_t*>(configJson.data()),
        configJson.size()
    );
    temp.flush();
    temp.close();
    if (written != configJson.size()) {
        LittleFS.remove("/config.tmp");
        return false;
    }

    LittleFS.remove("/config.bak");
    const bool hadConfig = LittleFS.exists("/config.json");
    if (hadConfig && !LittleFS.rename("/config.json", "/config.bak")) {
        LittleFS.remove("/config.tmp");
        return false;
    }
    if (!LittleFS.rename("/config.tmp", "/config.json")) {
        if (hadConfig) LittleFS.rename("/config.bak", "/config.json");
        LittleFS.remove("/config.tmp");
        return false;
    }
    LittleFS.remove("/config.bak");
    return true;
}

static bool formatStorage() {
    if (fsReady || !LittleFS.format()) return false;
    fsReady = LittleFS.begin(false);
    return fsReady;
}

static void recoverConfigTransaction() {
    const bool hasConfig = LittleFS.exists("/config.json");
    const bool hasBackup = LittleFS.exists("/config.bak");
    if (!hasConfig && hasBackup) LittleFS.rename("/config.bak", "/config.json");
    if (LittleFS.exists("/config.tmp")) LittleFS.remove("/config.tmp");
    if (LittleFS.exists("/config.bak") && LittleFS.exists("/config.json")) {
        LittleFS.remove("/config.bak");
    }
}

static void configurePins() {
    if (state.buttonPin >= 0) {
        pinMode(state.buttonPin, state.buttonInternalPullup ? INPUT_PULLUP : INPUT);
    }
    if (state.ledPin >= 0) {
        pinMode(state.ledPin, OUTPUT);
        digitalWrite(state.ledPin, state.ledActiveLow ? HIGH : LOW);
    }
}

static void writeLed() {
    if (state.ledPin >= 0) {
        const bool outputHigh = state.ledOn != state.ledActiveLow;
        digitalWrite(state.ledPin, outputHigh ? HIGH : LOW);
    }
}

void setup() {
    state.chipFamily = AULABOT_CHIP_FAMILY;
    Serial.begin(115200);
    fsReady = LittleFS.begin(false);
    if (fsReady) {
        recoverConfigTransaction();
        if (LittleFS.exists("/config.json")) {
            File configFile = LittleFS.open("/config.json", FILE_READ);
            if (configFile && configFile.size() <= MAX_CONFIG_BYTES) {
                std::string configJson;
                configJson.reserve(configFile.size());
                while (configFile.available()) configJson += static_cast<char>(configFile.read());
                std::string errorCode;
                if (!loadConfiguration(configJson, state, errorCode)) {
                    state.safeMode = true;
                    Serial.println("{\"event\":\"config_invalid\"}");
                }
            } else {
                state.safeMode = true;
                Serial.println("{\"event\":\"config_invalid\"}");
            }
            configFile.close();
        }
    } else {
        state.safeMode = true;
        Serial.println("{\"event\":\"storage_unavailable\"}");
    }
    state.storageReady = fsReady;
    configurePins();
    Serial.println("{\"event\":\"boot\"}");
}

void loop() {
    while (Serial.available()) {
        char c = (char)Serial.read();
        if (c == '\n') {
            if (lineTooLarge) {
                Serial.println("{\"ok\":false,\"error\":\"line_too_large\"}");
            } else {
                rx.trim();
                if (rx.length()) {
                    const int previousButtonPin = state.buttonPin;
                    const int previousLedPin = state.ledPin;
                    std::string reply = handleCommand(rx.c_str(), state, millis(), persistConfig, formatStorage);
                    if (previousButtonPin >= 0 && previousButtonPin != state.buttonPin) {
                        pinMode(previousButtonPin, INPUT);
                    }
                    if (previousLedPin >= 0 && previousLedPin != state.ledPin) {
                        pinMode(previousLedPin, INPUT);
                    }
                    configurePins();
                    writeLed();
                    Serial.println(reply.c_str());
                }
            }
            rx = "";
            lineTooLarge = false;
        } else if (!lineTooLarge) {
            if (rx.length() < MAX_LINE_BYTES) rx += c;
            else {
                rx = "";
                lineTooLarge = true;
            }
        }
    }

    if (state.configLoaded && state.buttonPin >= 0) {
        const bool pressed = digitalRead(state.buttonPin) == (state.buttonActiveLow ? LOW : HIGH);
        const bool wasLedOn = state.ledOn;
        updateButtonState(state, pressed, millis());
        if (wasLedOn != state.ledOn) writeLed();
    }
}
