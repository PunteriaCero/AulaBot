#include <Arduino.h>
#include <LittleFS.h>
#include <WiFi.h>
#include <esp_system.h>
#include "Protocol.h"
#include <algorithm>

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
static constexpr unsigned long WIFI_RETRY_INTERVAL_MS = 10000;
static constexpr unsigned long WIFI_SCAN_TIMEOUT_MS = 20000;
static bool wifiConnectionStarted = false;
static unsigned long nextWifiReconnectMs = 0;
static unsigned long wifiScanStartedAtMs = 0;

static const char* resetReasonName(esp_reset_reason_t reason) {
    switch (reason) {
        case ESP_RST_POWERON: return "power_on";
        case ESP_RST_EXT: return "external";
        case ESP_RST_SW: return "software";
        case ESP_RST_PANIC: return "panic";
        case ESP_RST_INT_WDT: return "interrupt_watchdog";
        case ESP_RST_TASK_WDT: return "task_watchdog";
        case ESP_RST_WDT: return "watchdog";
        case ESP_RST_DEEPSLEEP: return "deep_sleep";
        case ESP_RST_BROWNOUT: return "brownout";
        default: return "unknown";
    }
}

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
                if (peripheral.type == "passive_buzzer") {
                    ledcWriteTone(
                        peripheral.signalPin,
                        peripheral.actuatorOn ? peripheral.buzzerFrequencyHz : 0
                    );
                } else {
                    ledcWrite(peripheral.signalPin, peripheral.actuatorOn ? 32767 : 0);
                }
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

static void beginWifiConnection() {
    state.wifiCurrentSsid.clear();
    state.wifiIp.clear();
    state.wifiError.clear();
    if (!state.wifiEnabled || state.wifiSsid.empty()) {
        wifiConnectionStarted = false;
        state.wifiStatus = "disabled";
        if (state.wifiScanStatus != "scanning") WiFi.mode(WIFI_OFF);
        return;
    }

    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(true);
    if (state.wifiPassword.empty()) WiFi.begin(state.wifiSsid.c_str());
    else WiFi.begin(state.wifiSsid.c_str(), state.wifiPassword.c_str());
    wifiConnectionStarted = true;
    state.wifiStatus = "connecting";
    state.wifiError.clear();
    nextWifiReconnectMs = millis() + WIFI_RETRY_INTERVAL_MS;
}

static void updateWifiRuntime(unsigned long nowMs) {
    if (!state.wifiEnabled || state.wifiSsid.empty()) {
        state.wifiStatus = "disabled";
        state.wifiCurrentSsid.clear();
        state.wifiIp.clear();
        state.wifiError.clear();
        if (state.wifiScanStatus != "scanning" && WiFi.getMode() != WIFI_OFF) WiFi.mode(WIFI_OFF);
        return;
    }

    const wl_status_t status = WiFi.status();
    if (status == WL_CONNECTED) {
        state.wifiStatus = "connected";
        state.wifiCurrentSsid = WiFi.SSID().c_str();
        state.wifiIp = WiFi.localIP().toString().c_str();
        state.wifiError.clear();
        nextWifiReconnectMs = nowMs + WIFI_RETRY_INTERVAL_MS;
        return;
    }

    state.wifiCurrentSsid.clear();
    state.wifiIp.clear();
    if (status == WL_NO_SSID_AVAIL) {
        state.wifiStatus = "error";
        state.wifiError = "no_ap";
    } else if (status == WL_CONNECT_FAILED) {
        state.wifiStatus = "error";
        state.wifiError = "connection_failed";
    } else {
        state.wifiStatus = wifiConnectionStarted ? "connecting" : "disconnected";
        state.wifiError.clear();
    }

    if (state.wifiScanStatus == "scanning") return;
    if (!wifiConnectionStarted) {
        beginWifiConnection();
    } else if (static_cast<long>(nowMs - nextWifiReconnectMs) >= 0) {
        WiFi.reconnect();
        state.wifiStatus = "connecting";
        state.wifiError.clear();
        nextWifiReconnectMs = nowMs + WIFI_RETRY_INTERVAL_MS;
    }
}

static void finishWifiScan(int networkCount) {
    state.wifiNetworks.clear();
    state.wifiNetworks.reserve(static_cast<size_t>(networkCount));
    for (int index = 0; index < networkCount; ++index) {
        const String ssid = WiFi.SSID(index);
        WifiNetwork network;
        network.ssid = sanitizeWifiSsid(std::string(ssid.c_str(), ssid.length()));
        network.rssi = WiFi.RSSI(index);
        network.secured = WiFi.encryptionType(index) != WIFI_AUTH_OPEN;
        state.wifiNetworks.push_back(network);
    }
    std::sort(state.wifiNetworks.begin(), state.wifiNetworks.end(),
        [](const WifiNetwork& left, const WifiNetwork& right) {
            if (left.rssi != right.rssi) return left.rssi > right.rssi;
            return left.ssid < right.ssid;
        });
    state.wifiScanStatus = "complete";
    state.wifiScanError.clear();
    WiFi.scanDelete();
    if (!state.wifiEnabled) WiFi.mode(WIFI_OFF);
}

static void updateWifiScan() {
    if (state.wifiScanRequested) {
        state.wifiScanRequested = false;
        WiFi.mode(WIFI_STA);
        wifiScanStartedAtMs = millis();
        const int result = WiFi.scanNetworks(true);
        if (result == WIFI_SCAN_FAILED) {
            state.wifiScanStatus = "error";
            state.wifiScanError = "scan_failed";
            if (!state.wifiEnabled) WiFi.mode(WIFI_OFF);
        } else if (result >= 0) {
            finishWifiScan(result);
        }
    }

    if (state.wifiScanStatus != "scanning") return;
    if (static_cast<unsigned long>(millis() - wifiScanStartedAtMs) >= WIFI_SCAN_TIMEOUT_MS) {
        state.wifiScanStatus = "error";
        state.wifiScanError = "scan_timeout";
        WiFi.scanDelete();
        if (!state.wifiEnabled) WiFi.mode(WIFI_OFF);
        return;
    }
    const int result = WiFi.scanComplete();
    if (result == WIFI_SCAN_RUNNING) return;
    if (result == WIFI_SCAN_FAILED) {
        state.wifiScanStatus = "error";
        state.wifiScanError = "scan_failed";
        WiFi.scanDelete();
        if (!state.wifiEnabled) WiFi.mode(WIFI_OFF);
        return;
    }
    finishWifiScan(result);
}

void setup() {
    Serial.begin(115200);
    state.resetReason = resetReasonName(esp_reset_reason());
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
    state.nextSensorSampleMs = millis();
    beginWifiConnection();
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
                    const bool wifiConfigCommand = rx.indexOf("\"set_wifi_config\"") >= 0;
                    const std::string previousConfig = state.configJson;
                    const bool previousWifiEnabled = state.wifiEnabled;
                    const std::string previousWifiSsid = state.wifiSsid;
                    const std::string previousWifiPassword = state.wifiPassword;
                    const std::vector<PeripheralState> previousPeripherals = state.peripherals;
                    std::string reply = handleCommand(
                        rx.c_str(), state, millis(), persistConfig, formatStorage, persistBoardProfile
                    );
                    const bool replySent = configCommand &&
                        reply.find("\"ok\":true") != std::string::npos;
                    if (replySent) Serial.println(reply.c_str());
                    if (configCommand && reply.find("\"ok\":true") != std::string::npos) {
                        Serial.flush();
                    }
                    const bool wifiChanged = previousWifiEnabled != state.wifiEnabled ||
                        previousWifiSsid != state.wifiSsid || previousWifiPassword != state.wifiPassword;
                    if (configCommand || (state.configJson != previousConfig && !wifiConfigCommand)) {
                        resetPins(previousPeripherals);
                        configurePins();
                    }
                    if (wifiChanged) beginWifiConnection();
                    writeOutputs();
                    if (!replySent) Serial.println(reply.c_str());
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
    updateWifiRuntime(nowMs);
    updateWifiScan();
    if (state.configLoaded) {
        for (PeripheralState& peripheral : state.peripherals) {
            if (peripheral.type != "button") continue;
            const bool pressed = digitalRead(peripheral.signalPin) == (peripheral.activeLow ? LOW : HIGH);
            updatePeripheralButtonState(state, peripheral, pressed, nowMs);
        }
        expireActuatorTests(state, nowMs);
        const unsigned long samplePeriodMs = state.sensorStreamEnabled
            ? state.sensorStreamPeriodMs
            : 1000;
        if (static_cast<long>(nowMs - state.nextSensorSampleMs) >= 0) {
            sampleSensors();
            state.nextSensorSampleMs = nowMs + samplePeriodMs;
        }
        updateAutomationRuntime(state, nowMs);
        if (state.sensorStreamEnabled &&
            static_cast<long>(nowMs - state.nextSensorStreamMs) >= 0) {
            Serial.println(sensorEventJson(state).c_str());
            state.nextSensorStreamMs = nowMs + state.sensorStreamPeriodMs;
        }
        writeOutputs();
    }
}
