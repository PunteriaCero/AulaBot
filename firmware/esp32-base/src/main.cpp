#include <Arduino.h>
#include <ArduinoJson.h>
#include <LittleFS.h>
#include <WiFi.h>
#include <esp_system.h>
#include <esp_random.h>
#include <esp_http_server.h>
#include <freertos/FreeRTOS.h>
#include <freertos/semphr.h>
#include "ControlLease.h"
#include "Hash.h"
#include "Protocol.h"
#include <algorithm>
#include <climits>
#include <cstdlib>

#ifndef AULABOT_DEFAULT_BOARD_PROFILE_ID
#define AULABOT_DEFAULT_BOARD_PROFILE_ID "esp32-devkitc-v4"
#endif

static DeviceState state;
static ControlLease controlLease;
static httpd_handle_t wifiHttpServer = nullptr;
static SemaphoreHandle_t deviceStateMutex = nullptr;
static String rx;
static String bootId;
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
static std::string activeWifiClient;
static unsigned long lastWifiSequence = 0;
static unsigned long nextWifiServerRetryMs = 0;

static std::string randomHex(size_t byteCount) {
    std::vector<uint8_t> bytes(byteCount);
    esp_fill_random(bytes.data(), bytes.size());
    static constexpr char hex[] = "0123456789abcdef";
    std::string value;
    value.reserve(byteCount * 2);
    for (uint8_t byte : bytes) {
        value.push_back(hex[byte >> 4]);
        value.push_back(hex[byte & 0x0f]);
    }
    return value;
}

static bool isHex(const std::string& value, size_t length) {
    return value.size() == length && std::all_of(value.begin(), value.end(), [](unsigned char ch) {
        return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f');
    });
}

static bool persistPairingCode(const std::string& code) {
    if (!fsReady || !isHex(code, 32)) return false;
    File temp = LittleFS.open("/wifi-pairing.tmp", FILE_WRITE);
    if (!temp) return false;
    const size_t written = temp.write(
        reinterpret_cast<const uint8_t*>(code.data()),
        code.size()
    );
    temp.flush();
    temp.close();
    if (written != code.size()) {
        LittleFS.remove("/wifi-pairing.tmp");
        return false;
    }
    LittleFS.remove("/wifi-pairing.key");
    if (!LittleFS.rename("/wifi-pairing.tmp", "/wifi-pairing.key")) {
        LittleFS.remove("/wifi-pairing.tmp");
        return false;
    }
    return true;
}

static void loadPairingCode() {
    state.pairingCode.clear();
    if (!fsReady || !LittleFS.exists("/wifi-pairing.key")) return;
    File file = LittleFS.open("/wifi-pairing.key", FILE_READ);
    if (!file || file.size() != 32) {
        if (file) file.close();
        Serial.println("{\"event\":\"wifi_pairing_invalid\"}");
        return;
    }
    while (file.available()) state.pairingCode += static_cast<char>(file.read());
    file.close();
    if (!isHex(state.pairingCode, 32)) {
        state.pairingCode.clear();
        Serial.println("{\"event\":\"wifi_pairing_invalid\"}");
    }
}

static bool ensurePairingCode() {
    if (!state.pairingCode.empty()) return true;
    const std::string code = randomHex(16);
    if (!persistPairingCode(code)) return false;
    state.pairingCode = code;
    return true;
}

static bool constantTimeEquals(const std::string& left, const std::string& right) {
    if (left.size() != right.size()) return false;
    uint8_t difference = 0;
    for (size_t index = 0; index < left.size(); ++index) {
        difference |= static_cast<uint8_t>(left[index] ^ right[index]);
    }
    return difference == 0;
}

static bool isReadOnlyCommand(const std::string& command) {
    return command == "ping" || command == "get_status" || command == "get_wifi_status" ||
        command == "get_wifi_scan_status" || command == "get_wifi_scan_results" ||
        command == "get_config_hash" || command == "get_config" ||
        command == "get_runtime_state" || command == "read_sensor" ||
        command == "get_pairing_code";
}

static std::string dispatchCommand(
    const std::string& line,
    const std::string& owner,
    bool fromWifi
);
static void startWifiApi();
static void lockDeviceState();
static void unlockDeviceState();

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
        startWifiApi();
        if (!wifiHttpServer) state.wifiError = "local_server_failed";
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

static std::string dispatchCommand(
    const std::string& line,
    const std::string& owner,
    bool fromWifi
) {
    JsonDocument request;
    if (deserializeJson(request, line)) return "{\"ok\":false,\"error\":\"bad_json\"}";
    const std::string command = request["cmd"] | "";
    const unsigned long nowMs = millis();

    if (fromWifi && (command == "set_wifi_config" || command == "get_pairing_code")) {
        return "{\"ok\":false,\"error\":\"serial_only\"}";
    }

    if (command == "claim_control") {
        const bool force = request["force"] == true;
        if (fromWifi && force) return "{\"ok\":false,\"error\":\"not_allowed\"}";
        if (!controlLease.acquire(owner, nowMs, force)) return "{\"ok\":false,\"error\":\"control_busy\"}";
        if (owner == "serial") {
            activeWifiClient.clear();
            lastWifiSequence = 0;
        }
        return "{\"ok\":true,\"leaseMs\":30000}";
    }
    if (command == "heartbeat") {
        if (!controlLease.renew(owner, nowMs)) return "{\"ok\":false,\"error\":\"control_lease_expired\"}";
        return "{\"ok\":true}";
    }
    if (command == "release_control") {
        if (controlLease.activeOwner(nowMs) != owner) {
            return "{\"ok\":false,\"error\":\"control_busy\"}";
        }
        controlLease.release(owner);
        if (owner == "serial" || owner == "wifi:" + activeWifiClient) {
            activeWifiClient.clear();
            lastWifiSequence = 0;
        }
        return "{\"ok\":true}";
    }
    if (command == "get_pairing_code") {
        if (fromWifi) return "{\"ok\":false,\"error\":\"serial_only\"}";
        if (!ensurePairingCode()) return "{\"ok\":false,\"error\":\"storage_error\"}";
    }

    const std::string activeOwner = controlLease.activeOwner(nowMs);
    if (!isReadOnlyCommand(command) && activeOwner != owner) {
        if (!activeOwner.empty()) return "{\"ok\":false,\"error\":\"control_busy\"}";
        if (fromWifi) return "{\"ok\":false,\"error\":\"control_required\"}";
        if (!controlLease.acquire(owner, nowMs)) return "{\"ok\":false,\"error\":\"control_busy\"}";
    } else if (activeOwner == owner) {
        controlLease.renew(owner, nowMs);
    }

    if (command == "set_wifi_config" && !ensurePairingCode()) {
        return "{\"ok\":false,\"error\":\"storage_error\"}";
    }

    const std::string previousConfig = state.configJson;
    const bool previousWifiEnabled = state.wifiEnabled;
    const std::string previousWifiSsid = state.wifiSsid;
    const std::string previousWifiPassword = state.wifiPassword;
    const std::vector<PeripheralState> previousPeripherals = state.peripherals;
    std::string reply = handleCommand(
        request,
        state,
        nowMs,
        persistConfig,
        formatStorage,
        persistBoardProfile
    );
    const bool wifiChanged = previousWifiEnabled != state.wifiEnabled ||
        previousWifiSsid != state.wifiSsid || previousWifiPassword != state.wifiPassword;
    if (command == "set_config" || (state.configJson != previousConfig && command != "set_wifi_config")) {
        resetPins(previousPeripherals);
        configurePins();
    }
    if (wifiChanged) beginWifiConnection();
    writeOutputs();

    if (fromWifi && command == "get_config") {
        JsonDocument response;
        if (!deserializeJson(response, reply) &&
            response["config"]["device"]["wifi"]["password"].is<const char*>()) {
            response["config"]["device"]["wifi"]["password"] = "";
            reply = "";
            serializeJson(response, reply);
        }
    }
    return reply;
}

struct WifiCommandResult {
    int statusCode;
    std::string body;
};

static void addWifiCorsHeaders(httpd_req_t* request) {
    httpd_resp_set_hdr(request, "Access-Control-Allow-Origin", "*");
    httpd_resp_set_hdr(request, "Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    httpd_resp_set_hdr(
        request,
        "Access-Control-Allow-Headers",
        "Content-Type, X-AulaBot-Client, X-AulaBot-Sequence, X-AulaBot-Signature"
    );
    httpd_resp_set_hdr(request, "Access-Control-Allow-Private-Network", "true");
    httpd_resp_set_hdr(request, "Access-Control-Max-Age", "600");
    httpd_resp_set_hdr(request, "Vary", "Origin");
}

static esp_err_t sendWifiJson(httpd_req_t* request, int statusCode, const std::string& body) {
    addWifiCorsHeaders(request);
    httpd_resp_set_status(request, statusCode == 200 ? "200 OK" :
        statusCode == 400 ? "400 Bad Request" :
        statusCode == 403 ? "403 Forbidden" :
        statusCode == 409 ? "409 Conflict" : "500 Internal Server Error");
    httpd_resp_set_type(request, "application/json");
    return httpd_resp_send(request, body.c_str(), body.size());
}

static esp_err_t handleWifiHello(httpd_req_t* request) {
    JsonDocument response;
    response["ok"] = true;
    response["bootId"] = bootId;
    response["requiresPairing"] = true;
    std::string body;
    serializeJson(response, body);
    return sendWifiJson(request, 200, body);
}

static esp_err_t handleWifiOptions(httpd_req_t* request) {
    addWifiCorsHeaders(request);
    httpd_resp_set_status(request, "204 No Content");
    return httpd_resp_send(request, "", 0);
}

static std::string readWifiHeader(httpd_req_t* request, const char* name) {
    const size_t size = httpd_req_get_hdr_value_len(request, name);
    if (size == 0 || size > 64) return "";
    std::vector<char> value(size + 1);
    if (httpd_req_get_hdr_value_str(request, name, value.data(), value.size()) != ESP_OK) return "";
    return std::string(value.data(), size);
}

static WifiCommandResult processWifiCommand(
    const std::string& body,
    const std::string& clientId,
    unsigned long sequence,
    const std::string& signature
) {
    if (state.pairingCode.empty()) return {403, "{\"ok\":false,\"error\":\"pairing_required\"}"};
    if (!isHex(clientId, 32) || !isHex(signature, 64) || sequence == 0) {
        return {400, "{\"ok\":false,\"error\":\"invalid_request\"}"};
    }

    const std::string signedMessage = std::string(bootId.c_str()) + "\n" +
        clientId + "\n" + std::to_string(sequence) + "\n" + body;
    const std::string expectedSignature = hmacSha256Hex(state.pairingCode, signedMessage);
    if (!constantTimeEquals(signature, expectedSignature)) {
        return {403, "{\"ok\":false,\"error\":\"pairing_invalid\"}"};
    }

    JsonDocument request;
    if (deserializeJson(request, body)) return {400, "{\"ok\":false,\"error\":\"bad_json\"}"};
    const std::string command = request["cmd"] | "";
    const std::string owner = "wifi:" + clientId;
    const std::string currentOwner = controlLease.activeOwner(millis());
    const bool claiming = command == "claim_control";
    const bool ownsControl = currentOwner == owner && activeWifiClient == clientId;
    if (!claiming && !ownsControl && !isReadOnlyCommand(command)) {
        return {409, currentOwner.empty()
            ? "{\"ok\":false,\"error\":\"control_required\"}"
            : "{\"ok\":false,\"error\":\"control_busy\"}"};
    }
    if (ownsControl && sequence <= lastWifiSequence) {
        return {409, "{\"ok\":false,\"error\":\"replayed_request\"}"};
    }
    if (claiming && clientId == activeWifiClient && sequence <= lastWifiSequence) {
        return {409, "{\"ok\":false,\"error\":\"replayed_request\"}"};
    }

    const std::string reply = dispatchCommand(body, owner, true);
    JsonDocument parsedReply;
    const bool success = !deserializeJson(parsedReply, reply) && parsedReply["ok"] == true;
    if (success) {
        if (claiming && currentOwner != owner) {
            activeWifiClient = clientId;
            lastWifiSequence = 0;
        }
        if (ownsControl || claiming) lastWifiSequence = sequence;
        if (command == "release_control") {
            activeWifiClient.clear();
            lastWifiSequence = 0;
        }
    }
    return {success ? 200 : 409, reply};
}

static esp_err_t handleWifiCommand(httpd_req_t* request) {
    if (request->content_len == 0 || request->content_len > MAX_LINE_BYTES) {
        return sendWifiJson(request, 400, "{\"ok\":false,\"error\":\"invalid_request\"}");
    }
    std::string body(request->content_len, '\0');
    size_t receivedBytes = 0;
    while (receivedBytes < request->content_len) {
        const int received = httpd_req_recv(
            request,
            &body[receivedBytes],
            request->content_len - receivedBytes
        );
        if (received <= 0) {
            return sendWifiJson(request, 400, "{\"ok\":false,\"error\":\"incomplete_request\"}");
        }
        receivedBytes += static_cast<size_t>(received);
    }

    const std::string clientId = readWifiHeader(request, "X-AulaBot-Client");
    const std::string sequenceText = readWifiHeader(request, "X-AulaBot-Sequence");
    const std::string signature = readWifiHeader(request, "X-AulaBot-Signature");
    if (sequenceText.empty() || sequenceText.size() > 10 ||
        !std::all_of(sequenceText.begin(), sequenceText.end(), [](unsigned char ch) {
            return ch >= '0' && ch <= '9';
        })) {
        return sendWifiJson(request, 400, "{\"ok\":false,\"error\":\"invalid_request\"}");
    }
    unsigned long sequence = 0;
    for (char digit : sequenceText) {
        const unsigned long value = static_cast<unsigned long>(digit - '0');
        if (sequence > (ULONG_MAX - value) / 10) {
            return sendWifiJson(request, 400, "{\"ok\":false,\"error\":\"invalid_request\"}");
        }
        sequence = sequence * 10 + value;
    }
    if (sequence == 0) return sendWifiJson(request, 400, "{\"ok\":false,\"error\":\"invalid_request\"}");

    if (!deviceStateMutex || xSemaphoreTake(deviceStateMutex, portMAX_DELAY) != pdTRUE) {
        return sendWifiJson(request, 500, "{\"ok\":false,\"error\":\"device_busy\"}");
    }
    const WifiCommandResult result = processWifiCommand(body, clientId, sequence, signature);
    xSemaphoreGive(deviceStateMutex);
    return sendWifiJson(request, result.statusCode, result.body);
}

static void registerWifiApi() {
    httpd_config_t config = HTTPD_DEFAULT_CONFIG();
    config.server_port = 80;
    config.max_open_sockets = 2;
    config.lru_purge_enable = true;
    config.stack_size = 8192;
    if (httpd_start(&wifiHttpServer, &config) != ESP_OK) {
        wifiHttpServer = nullptr;
        state.wifiError = "local_server_failed";
        Serial.println("{\"event\":\"wifi_http_server_failed\"}");
        return;
    }

    httpd_uri_t helloUri = {};
    helloUri.uri = "/api/hello";
    helloUri.method = HTTP_GET;
    helloUri.handler = handleWifiHello;
    httpd_uri_t commandUri = {};
    commandUri.uri = "/api/command";
    commandUri.method = HTTP_POST;
    commandUri.handler = handleWifiCommand;
    httpd_uri_t helloOptionsUri = {};
    helloOptionsUri.uri = "/api/hello";
    helloOptionsUri.method = HTTP_OPTIONS;
    helloOptionsUri.handler = handleWifiOptions;
    httpd_uri_t commandOptionsUri = {};
    commandOptionsUri.uri = "/api/command";
    commandOptionsUri.method = HTTP_OPTIONS;
    commandOptionsUri.handler = handleWifiOptions;
    if (httpd_register_uri_handler(wifiHttpServer, &helloUri) != ESP_OK ||
        httpd_register_uri_handler(wifiHttpServer, &commandUri) != ESP_OK ||
        httpd_register_uri_handler(wifiHttpServer, &helloOptionsUri) != ESP_OK ||
        httpd_register_uri_handler(wifiHttpServer, &commandOptionsUri) != ESP_OK) {
        httpd_stop(wifiHttpServer);
        wifiHttpServer = nullptr;
        state.wifiError = "local_server_failed";
        Serial.println("{\"event\":\"wifi_http_server_failed\"}");
    }
}

static void startWifiApi() {
    if (wifiHttpServer || !state.wifiEnabled || state.wifiIp.empty() || !deviceStateMutex) return;
    if (static_cast<long>(millis() - nextWifiServerRetryMs) < 0) return;
    nextWifiServerRetryMs = millis() + WIFI_RETRY_INTERVAL_MS;
    registerWifiApi();
}

static void lockDeviceState() {
    if (deviceStateMutex) xSemaphoreTake(deviceStateMutex, portMAX_DELAY);
}

static void unlockDeviceState() {
    if (deviceStateMutex) xSemaphoreGive(deviceStateMutex);
}

void setup() {
    bootId = randomHex(16).c_str();
    Serial.begin(115200);
    state.resetReason = resetReasonName(esp_reset_reason());
    deviceStateMutex = xSemaphoreCreateMutex();
    if (!deviceStateMutex) Serial.println("{\"event\":\"device_lock_unavailable\"}");
    fsReady = LittleFS.begin(false);
    if (fsReady) {
        recoverConfigTransaction();
        recoverBoardProfileTransaction();
        loadPairingCode();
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
                    lockDeviceState();
                    const std::string reply = dispatchCommand(rx.c_str(), "serial", false);
                    unlockDeviceState();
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
    lockDeviceState();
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
    controlLease.activeOwner(nowMs);
    unlockDeviceState();
}
