#include <Arduino.h>
#include <LittleFS.h>
#include "Protocol.h"

#ifndef AULABOT_DEFAULT_BOARD_PROFILE_ID
#define AULABOT_DEFAULT_BOARD_PROFILE_ID "esp32-devkitc-v4"
#endif

static DeviceState state;
static String rx;
static bool fsReady = false;
static bool lineTooLarge = false;
static constexpr size_t MAX_LINE_BYTES = 17024;
static constexpr size_t MAX_CONFIG_BYTES = 16 * 1024;
static constexpr size_t MAX_BOARD_PROFILE_BYTES = 64;
static constexpr unsigned long ULTRASONIC_TIMEOUT_US = 30000;
static constexpr unsigned long DHT_PULSE_TIMEOUT_US = 120;
static constexpr int SERVO_MIN_PULSE_US = 1000;
static constexpr int SERVO_MAX_PULSE_US = 2000;

static bool persistBoardProfile(const std::string& boardProfileId) {
    if (!fsReady || boardProfileId.size() > MAX_BOARD_PROFILE_BYTES) return false;

    File temp = LittleFS.open("/board-profile.tmp", FILE_WRITE);
    if (!temp) return false;
    const size_t written = temp.write(
        reinterpret_cast<const uint8_t*>(boardProfileId.data()),
        boardProfileId.size()
    );
    temp.flush();
    temp.close();
    if (written != boardProfileId.size()) {
        LittleFS.remove("/board-profile.tmp");
        return false;
    }

    LittleFS.remove("/board-profile.bak");
    const bool hadProfile = LittleFS.exists("/board-profile");
    if (hadProfile && !LittleFS.rename("/board-profile", "/board-profile.bak")) {
        LittleFS.remove("/board-profile.tmp");
        return false;
    }
    if (!LittleFS.rename("/board-profile.tmp", "/board-profile")) {
        if (hadProfile) LittleFS.rename("/board-profile.bak", "/board-profile");
        LittleFS.remove("/board-profile.tmp");
        return false;
    }
    LittleFS.remove("/board-profile.bak");
    return true;
}

static void recoverBoardProfileTransaction() {
    const bool hasProfile = LittleFS.exists("/board-profile");
    const bool hasBackup = LittleFS.exists("/board-profile.bak");
    if (!hasProfile && hasBackup) LittleFS.rename("/board-profile.bak", "/board-profile");
    if (LittleFS.exists("/board-profile.tmp")) LittleFS.remove("/board-profile.tmp");
    if (LittleFS.exists("/board-profile.bak") && LittleFS.exists("/board-profile")) {
        LittleFS.remove("/board-profile.bak");
    }
}

static void loadBoardProfile() {
    state.boardProfileId = AULABOT_DEFAULT_BOARD_PROFILE_ID;
    state.boardProfileStored = false;
    if (!fsReady || !LittleFS.exists("/board-profile")) return;

    File profileFile = LittleFS.open("/board-profile", FILE_READ);
    if (!profileFile || profileFile.size() == 0 || profileFile.size() > MAX_BOARD_PROFILE_BYTES) {
        if (profileFile) profileFile.close();
        Serial.println("{\"event\":\"board_profile_invalid\"}");
        return;
    }
    std::string boardProfileId;
    boardProfileId.reserve(profileFile.size());
    while (profileFile.available()) boardProfileId += static_cast<char>(profileFile.read());
    profileFile.close();
    if (!boardProfileMatchesFamily(boardProfileId, state.chipFamily)) {
        Serial.println("{\"event\":\"board_profile_invalid\"}");
        return;
    }
    state.boardProfileId = boardProfileId;
    state.boardProfileStored = true;
}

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

static bool isAnalogPeripheral(const PeripheralState& peripheral) {
    return peripheral.type == "potentiometer" || peripheral.type == "photoresistor";
}

static bool isDhtPeripheral(const PeripheralState& peripheral) {
    return peripheral.type == "dht" || peripheral.type == "dht11";
}

static bool isPwmPeripheral(const PeripheralState& peripheral) {
    return peripheral.type == "servo" || peripheral.type == "buzzer" ||
           peripheral.type == "passive_buzzer";
}

static void resetPins(const std::vector<PeripheralState>& previous) {
    for (const PeripheralState& peripheral : previous) {
        if (peripheral.pwmChannel >= 0 && peripheral.signalPin >= 0) {
            ledcDetach(peripheral.signalPin);
        }
        if (peripheral.signalPin >= 0) pinMode(peripheral.signalPin, INPUT);
        if (peripheral.trigPin >= 0) pinMode(peripheral.trigPin, INPUT);
        if (peripheral.echoPin >= 0) pinMode(peripheral.echoPin, INPUT);
    }
}

static void writeServo(const PeripheralState& peripheral) {
    if (peripheral.pwmChannel < 0) return;
    const int pulseUs = SERVO_MIN_PULSE_US +
        (SERVO_MAX_PULSE_US - SERVO_MIN_PULSE_US) * peripheral.servoAngle / 180;
    const uint32_t duty = static_cast<uint32_t>(pulseUs) * 65535UL / 20000UL;
    ledcWrite(peripheral.signalPin, duty);
}

static void configurePins() {
    analogReadResolution(12);
    int pwmChannel = 0;
    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.type == "button") {
            pinMode(peripheral.signalPin, peripheral.internalPullup ? INPUT_PULLUP : INPUT);
        } else if (peripheral.type == "led") {
            pinMode(peripheral.signalPin, OUTPUT);
            peripheral.actuatorOn = false;
        } else if (peripheral.type == "ultrasonic") {
            pinMode(peripheral.trigPin, OUTPUT);
            digitalWrite(peripheral.trigPin, LOW);
            pinMode(peripheral.echoPin, INPUT);
        } else if (isDhtPeripheral(peripheral)) {
            pinMode(peripheral.signalPin, INPUT_PULLUP);
        } else if (isAnalogPeripheral(peripheral)) {
            pinMode(peripheral.signalPin, INPUT);
            analogSetPinAttenuation(peripheral.signalPin, ADC_11db);
        } else if (isPwmPeripheral(peripheral)) {
            peripheral.pwmChannel = pwmChannel++;
            const double frequency = peripheral.type == "servo" ? 50.0 : 2000.0;
            if (!ledcAttachChannel(peripheral.signalPin, static_cast<uint32_t>(frequency), 16, peripheral.pwmChannel)) {
                peripheral.pwmChannel = -1;
                continue;
            }
            if (peripheral.type == "servo") {
                peripheral.servoAngle = 90;
                writeServo(peripheral);
            } else {
                peripheral.actuatorOn = false;
                ledcWrite(peripheral.signalPin, 0);
            }
        }
    }
}

static void writeOutputs() {
    for (PeripheralState& peripheral : state.peripherals) {
        if (peripheral.type == "led") {
            const bool outputHigh = peripheral.actuatorOn != peripheral.activeLow;
            digitalWrite(peripheral.signalPin, outputHigh ? HIGH : LOW);
        } else if (peripheral.type == "servo") {
            writeServo(peripheral);
        } else if (peripheral.type == "buzzer" || peripheral.type == "passive_buzzer") {
            if (peripheral.pwmChannel >= 0) {
                ledcWrite(peripheral.signalPin, peripheral.actuatorOn ? 32767 : 0);
            }
        }
    }
}

static bool readDht11(int pin, int& temperatureC, int& humidityPct) {
    uint8_t bytes[5] = {};
    pinMode(pin, OUTPUT);
    digitalWrite(pin, LOW);
    delay(18);
    digitalWrite(pin, HIGH);
    delayMicroseconds(30);
    pinMode(pin, INPUT_PULLUP);
    if (pulseIn(pin, LOW, DHT_PULSE_TIMEOUT_US) == 0 ||
        pulseIn(pin, HIGH, DHT_PULSE_TIMEOUT_US) == 0) return false;
    for (int bit = 0; bit < 40; ++bit) {
        if (pulseIn(pin, LOW, DHT_PULSE_TIMEOUT_US) == 0) return false;
        const unsigned long highUs = pulseIn(pin, HIGH, DHT_PULSE_TIMEOUT_US);
        if (highUs == 0) return false;
        bytes[bit / 8] <<= 1;
        if (highUs > 50) bytes[bit / 8] |= 1;
    }
    if (static_cast<uint8_t>(bytes[0] + bytes[1] + bytes[2] + bytes[3]) != bytes[4]) return false;
    humidityPct = bytes[0];
    temperatureC = bytes[2];
    return true;
}

static void sampleSensors() {
    for (PeripheralState& peripheral : state.peripherals) {
        if (isAnalogPeripheral(peripheral)) {
            peripheral.reading = analogRead(peripheral.signalPin);
            peripheral.hasReading = true;
        } else if (peripheral.type == "ultrasonic") {
            digitalWrite(peripheral.trigPin, LOW);
            delayMicroseconds(2);
            digitalWrite(peripheral.trigPin, HIGH);
            delayMicroseconds(10);
            digitalWrite(peripheral.trigPin, LOW);
            const unsigned long duration = pulseIn(peripheral.echoPin, HIGH, ULTRASONIC_TIMEOUT_US);
            peripheral.hasReading = duration > 0;
            if (duration > 0) peripheral.reading = duration / 58.0;
        } else if (isDhtPeripheral(peripheral)) {
            int temperatureC = 0;
            int humidityPct = 0;
            if (readDht11(peripheral.signalPin, temperatureC, humidityPct)) {
                peripheral.reading = temperatureC;
                peripheral.humidityPct = humidityPct;
                peripheral.hasReading = true;
            } else {
                peripheral.hasReading = false;
            }
        }
    }
}

void setup() {
    Serial.begin(115200);
    fsReady = LittleFS.begin(false);
    if (fsReady) {
        recoverConfigTransaction();
        recoverBoardProfileTransaction();
        loadBoardProfile();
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
    state.sensorStreamEnabled = state.configLoaded;
    state.nextSensorStreamMs = millis();
    writeOutputs();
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
                    const bool configCommand = rx.indexOf("\"set_config\"") >= 0;
                    const std::string previousConfig = state.configJson;
                    const std::vector<PeripheralState> previousPeripherals = state.peripherals;
                    std::string reply = handleCommand(
                        rx.c_str(), state, millis(), persistConfig, formatStorage, persistBoardProfile
                    );
                    if (configCommand || state.configJson != previousConfig) {
                        resetPins(previousPeripherals);
                        configurePins();
                    }
                    writeOutputs();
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

    const unsigned long nowMs = millis();
    if (state.configLoaded) {
        for (PeripheralState& peripheral : state.peripherals) {
            if (peripheral.type != "button") continue;
            const bool pressed = digitalRead(peripheral.signalPin) == (peripheral.activeLow ? LOW : HIGH);
            const bool wasLedOn = state.ledOn;
            updatePeripheralButtonState(state, peripheral, pressed, nowMs);
            if (wasLedOn != state.ledOn) writeOutputs();
        }
        expireActuatorTests(state, nowMs);
        writeOutputs();
        if (state.sensorStreamEnabled &&
            static_cast<long>(nowMs - state.nextSensorStreamMs) >= 0) {
            sampleSensors();
            Serial.println(sensorEventJson(state).c_str());
            state.nextSensorStreamMs = nowMs + state.sensorStreamPeriodMs;
        }
    }
}
