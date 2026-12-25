#include <ArduinoJson.h>
#include <unity.h>
#include "ControlLease.h"
#include "Hash.h"
#include "Protocol.h"

void setUp() {}
void tearDown() {}

static bool persistSucceeded = true;
static std::string persistedConfig;
static bool formatSucceeded = true;
static bool persistBoardProfileSucceeded = true;
static std::string persistedBoardProfile;

static bool persistConfig(const std::string& configJson) {
    persistedConfig = configJson;
    return persistSucceeded;
}

static bool formatStorage() {
    return formatSucceeded;
}

static bool persistBoardProfile(const std::string& boardProfileId) {
    persistedBoardProfile = boardProfileId;
    return persistBoardProfileSucceeded;
}

static bool ensureTestPairingCode(std::string& pairingCode) {
    if (pairingCode.empty()) pairingCode = "0123456789abcdef0123456789abcdef";
    return true;
}

static const char* validConfig = R"({
  "schemaVersion":"1.0",
  "device":{"name":"Boton LED","wifi":{"enabled":false,"ssid":"","password":""}},
  "peripherals":[
    {"id":"boton","name":"Boton","type":"button","role":"sensor","pins":{"signal":26},"config":{"activeLow":true,"internalPullup":true,"debounceMs":50}},
    {"id":"luz","name":"LED","type":"led","role":"actuator","pins":{"signal":25},"config":{"activeLow":false,"pwm":false}}
  ],
  "automations":[
    {"id":"alternar_led","name":"Boton alterna el LED","enabled":true,"authoringMode":"form",
     "trigger":{"kind":"reading_changed","sourceId":"boton","op":"eq","value":true},
     "conditions":[],"actions":[{"type":"toggle_led","targetId":"luz"}],"cooldownMs":0}
  ]
})";

static JsonDocument parse(const std::string& s) {
    JsonDocument d;
    TEST_ASSERT_FALSE_MESSAGE(deserializeJson(d, s), "respuesta no es JSON válido");
    return d;
}

static std::string dispatchProtocolLine(
    const std::string& line,
    DeviceState& state,
    ControlLease& lease,
    const std::string& owner = "serial",
    bool fromWifi = false,
    unsigned long nowMs = 0,
    EnsurePairingCode ensurePairingCode = nullptr
) {
    JsonDocument request;
    TEST_ASSERT_FALSE_MESSAGE(deserializeJson(request, line), "comando no es JSON válido");
    return dispatchProtocolCommand(
        request,
        state,
        lease,
        owner,
        fromWifi,
        nowMs,
        persistConfig,
        formatStorage,
        persistBoardProfile,
        ensurePairingCode
    );
}

void test_ping() {
    DeviceState st;
    auto r = parse(handleCommand("{\"cmd\":\"ping\"}", st, 0));
    TEST_ASSERT_TRUE(r["ok"].as<bool>());
    TEST_ASSERT_TRUE(r["pong"].as<bool>());
}

void test_get_status() {
    DeviceState st;
    st.chipFamily = "ESP32-S3";
    st.boardProfileId = "esp32-s3-devkitc-1-v1-1-n16r8";
    st.boardProfileStored = true;
    st.safeMode = true;
    st.resetReason = "brownout";
    auto r = parse(handleCommand("{\"cmd\":\"get_status\"}", st, 1234));
    TEST_ASSERT_TRUE(r["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("1.0", r["schemaVersion"] | "");
    TEST_ASSERT_EQUAL_STRING("ESP32-S3", r["chipFamily"] | "");
    TEST_ASSERT_EQUAL_STRING("esp32-s3-devkitc-1-v1-1-n16r8", r["boardProfileId"] | "");
    TEST_ASSERT_TRUE(r["boardProfileStored"].as<bool>());
    TEST_ASSERT_TRUE(r["safeMode"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("brownout", r["resetReason"] | "");
    TEST_ASSERT_EQUAL_UINT32(1234, r["uptimeMs"].as<uint32_t>());
}

void test_wifi_status_never_returns_credentials() {
    DeviceState st;
    st.wifiEnabled = true;
    st.wifiSsid = "Aula";
    st.wifiPassword = "secret123";
    st.wifiStatus = "connected";
    st.wifiCurrentSsid = "Aula";
    st.wifiIp = "192.168.1.20";

    const auto response = parse(handleCommand("{\"cmd\":\"get_wifi_status\"}", st, 0));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("connected", response["status"] | "");
    TEST_ASSERT_EQUAL_STRING("Aula", response["ssid"] | "");
    TEST_ASSERT_EQUAL_STRING("192.168.1.20", response["ip"] | "");
    TEST_ASSERT_TRUE(response["hasPassword"].as<bool>());
    TEST_ASSERT_FALSE(response["password"].is<const char*>());
}

void test_wifi_config_persists_and_preserves_saved_password() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    st.storageReady = true;
    persistSucceeded = true;
    persistedConfig.clear();

    const auto saved = parse(handleCommand(
        "{\"cmd\":\"set_wifi_config\",\"ssid\":\"Aula\",\"password\":\"secret123\",\"openNetwork\":false}",
        st,
        0,
        persistConfig
    ));
    TEST_ASSERT_TRUE_MESSAGE(saved["ok"].as<bool>(), saved["error"] | "unknown error");
    TEST_ASSERT_EQUAL_STRING("secret123", st.wifiPassword.c_str());
    TEST_ASSERT_FALSE(saved["password"].is<const char*>());
    auto config = parse(persistedConfig);
    TEST_ASSERT_EQUAL_STRING("Aula", config["device"]["wifi"]["ssid"] | "");
    TEST_ASSERT_EQUAL_STRING("secret123", config["device"]["wifi"]["password"] | "");

    const auto updated = parse(handleCommand(
        "{\"cmd\":\"set_wifi_config\",\"ssid\":\"Aula\",\"password\":\"\",\"openNetwork\":false}",
        st,
        0,
        persistConfig
    ));
    TEST_ASSERT_TRUE(updated["ok"].as<bool>());
    config = parse(persistedConfig);
    TEST_ASSERT_EQUAL_STRING("secret123", config["device"]["wifi"]["password"] | "");

    const std::string command = std::string("{\"cmd\":\"set_config\",\"config\":") + validConfig + "}";
    const auto synced = parse(handleCommand(command, st, 0, persistConfig));
    TEST_ASSERT_TRUE(synced["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("secret123", st.wifiPassword.c_str());
    config = parse(persistedConfig);
    TEST_ASSERT_EQUAL_STRING("secret123", config["device"]["wifi"]["password"] | "");
}

void test_wifi_ssid_sanitizes_invalid_bytes() {
    TEST_ASSERT_EQUAL_STRING("Red Aula", sanitizeWifiSsid("Red Aula").c_str());
    TEST_ASSERT_EQUAL_STRING("Aula?", sanitizeWifiSsid(std::string("Aula\xef\xbf\xbd", 7)).c_str());
    TEST_ASSERT_EQUAL_STRING("Red?", sanitizeWifiSsid(std::string("Red\n\xff", 5)).c_str());
}

void test_wifi_scan_results_are_paginated() {
    DeviceState st;
    st.wifiScanStatus = "complete";
    for (int index = 0; index < 12; ++index) {
        WifiNetwork network;
        network.ssid = "Red " + std::to_string(index);
        network.rssi = -30 - index;
        network.secured = true;
        st.wifiNetworks.push_back(network);
    }

    const auto firstPage = parse(handleCommand(
        "{\"cmd\":\"get_wifi_scan_results\",\"offset\":0,\"limit\":10}", st, 0
    ));
    TEST_ASSERT_TRUE(firstPage["ok"].as<bool>());
    TEST_ASSERT_EQUAL_UINT(10, firstPage["networks"].size());
    TEST_ASSERT_EQUAL_UINT(12, firstPage["total"].as<unsigned int>());

    const auto lastPage = parse(handleCommand(
        "{\"cmd\":\"get_wifi_scan_results\",\"offset\":10,\"limit\":10}", st, 0
    ));
    TEST_ASSERT_TRUE(lastPage["ok"].as<bool>());
    TEST_ASSERT_EQUAL_UINT(2, lastPage["networks"].size());
    TEST_ASSERT_EQUAL_STRING("Red 10", lastPage["networks"][0]["ssid"] | "");
}

void test_wifi_scan_command_lifecycle() {
    DeviceState st;

    const auto started = parse(handleCommand("{\"cmd\":\"start_wifi_scan\"}", st, 0));
    TEST_ASSERT_TRUE(started["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("scanning", started["status"] | "");

    const auto status = parse(handleCommand("{\"cmd\":\"get_wifi_scan_status\"}", st, 1));
    TEST_ASSERT_EQUAL_STRING("scanning", status["status"] | "");
    TEST_ASSERT_EQUAL_UINT(0, status["total"].as<unsigned int>());

    const auto results = parse(handleCommand(
        "{\"cmd\":\"get_wifi_scan_results\",\"offset\":0,\"limit\":10}", st, 2
    ));
    TEST_ASSERT_FALSE(results["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("wifi_scan_not_ready", results["error"] | "");
}

void test_wifi_config_requires_password_or_explicit_open_network() {
    DeviceState st;
    st.storageReady = true;
    persistSucceeded = true;

    const auto protectedWithoutPassword = parse(handleCommand(
        "{\"cmd\":\"set_wifi_config\",\"ssid\":\"Aula\",\"password\":\"\",\"openNetwork\":false}",
        st,
        0,
        persistConfig
    ));
    TEST_ASSERT_FALSE(protectedWithoutPassword["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("wifi_password_required", protectedWithoutPassword["error"] | "");
    TEST_ASSERT_FALSE(st.configLoaded);

    const auto openNetwork = parse(handleCommand(
        "{\"cmd\":\"set_wifi_config\",\"ssid\":\"Aula abierta\",\"password\":\"\",\"openNetwork\":true}",
        st,
        0,
        persistConfig
    ));
    TEST_ASSERT_TRUE(openNetwork["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.wifiEnabled);
    TEST_ASSERT_TRUE(st.wifiPassword.empty());
    TEST_ASSERT_EQUAL_STRING("Aula abierta", st.wifiSsid.c_str());
}

void test_board_profile_is_family_checked_and_persisted() {
    DeviceState st;
    st.chipFamily = "ESP32-C3";
    st.storageReady = true;
    persistedBoardProfile.clear();
    persistBoardProfileSucceeded = true;

    JsonDocument saved = parse(handleCommand(
        "{\"cmd\":\"set_board_profile\",\"boardProfileId\":\"esp32-c3-devkitm-1-v1-mini-1\"}",
        st,
        0,
        nullptr,
        nullptr,
        persistBoardProfile
    ));
    TEST_ASSERT_TRUE(saved["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("esp32-c3-devkitm-1-v1-mini-1", st.boardProfileId.c_str());
    TEST_ASSERT_EQUAL_STRING("esp32-c3-devkitm-1-v1-mini-1", persistedBoardProfile.c_str());
    TEST_ASSERT_TRUE(st.boardProfileStored);

    JsonDocument mismatch = parse(handleCommand(
        "{\"cmd\":\"set_board_profile\",\"boardProfileId\":\"esp32-s3-devkitc-1-v1-1-n16r8\"}",
        st,
        0,
        nullptr,
        nullptr,
        persistBoardProfile
    ));
    TEST_ASSERT_FALSE(mismatch["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("board_profile_mismatch", mismatch["error"] | "");
    TEST_ASSERT_EQUAL_STRING("esp32-c3-devkitm-1-v1-mini-1", st.boardProfileId.c_str());

    DeviceState failedState;
    failedState.chipFamily = "ESP32-C3";
    failedState.boardProfileId = "esp32-c3-devkitm-1-v1-mini-1";
    failedState.storageReady = true;
    persistBoardProfileSucceeded = false;
    JsonDocument storageError = parse(handleCommand(
        "{\"cmd\":\"set_board_profile\",\"boardProfileId\":\"esp32-c3-devkitm-1-v1-mini-1\"}",
        failedState,
        0,
        nullptr,
        nullptr,
        persistBoardProfile
    ));
    TEST_ASSERT_FALSE(storageError["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("storage_error", storageError["error"] | "");
    TEST_ASSERT_FALSE(failedState.boardProfileStored);
}

void test_get_runtime_state_reports_debounced_button_and_led() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    updatePeripheralButtonState(st, st.peripherals[0], false, 0);
    updatePeripheralButtonState(st, st.peripherals[0], true, 10);
    updatePeripheralButtonState(st, st.peripherals[0], true, 60);
    st.peripherals[1].actuatorOn = true;
    st.ledOn = true;

    auto response = parse(handleCommand("{\"cmd\":\"get_runtime_state\"}", st, 60));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_TRUE(response["buttonPressed"].as<bool>());
    TEST_ASSERT_TRUE(response["ledOn"].as<bool>());
    TEST_ASSERT_TRUE(response["components"]["boton"].as<bool>());
    TEST_ASSERT_TRUE(response["components"]["luz"].as<bool>());
}

void test_get_runtime_state_requires_configuration() {
    DeviceState st;
    auto response = parse(handleCommand("{\"cmd\":\"get_runtime_state\"}", st, 0));
    TEST_ASSERT_FALSE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("invalid_config", response["error"] | "");
}

void test_get_config_returns_loaded_configuration() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));

    const auto response = parse(handleCommand("{\"cmd\":\"get_config\"}", st, 0));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("Boton LED", response["config"]["device"]["name"] | "");
    TEST_ASSERT_EQUAL_UINT(2, response["config"]["peripherals"].size());
}

void test_bad_json() {
    DeviceState st;
    auto r = parse(handleCommand("{no es json", st, 0));
    TEST_ASSERT_FALSE(r["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("bad_json", r["error"] | "");
}

void test_handle_command_reuses_parsed_request() {
    JsonDocument request;
    const std::string line = std::string("{\"cmd\":\"set_config\",\"config\":") + validConfig + "}";
    TEST_ASSERT_FALSE(deserializeJson(request, line));
    DeviceState st;

    const auto response = parse(handleCommand(request, st, 0, persistConfig, nullptr, nullptr));

    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.configLoaded);
}

void test_unknown_and_unimplemented() {
    DeviceState st;
    TEST_ASSERT_EQUAL_STRING("unknown_cmd", parse(handleCommand("{\"cmd\":\"x\"}", st, 0))["error"] | "");
    TEST_ASSERT_EQUAL_STRING("invalid_config", parse(handleCommand("{\"cmd\":\"set_config\"}", st, 0))["error"] | "");
}

void test_sha256_known_vector() {
    TEST_ASSERT_EQUAL_STRING("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
                             sha256Hex("abc").c_str());
}

void test_hmac_sha256_matches_standard_vector() {
    const std::string key(20, static_cast<char>(0x0b));
    TEST_ASSERT_EQUAL_STRING(
        "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7",
        hmacSha256Hex(key, "Hi There").c_str()
    );
}

void test_protocol_dispatch_handles_control_commands() {
    DeviceState st;
    ControlLease lease;

    const auto claimed = parse(dispatchProtocolLine(
        "{\"cmd\":\"claim_control\"}", st, lease, "serial", false, 100
    ));
    TEST_ASSERT_TRUE(claimed["ok"].as<bool>());
    TEST_ASSERT_EQUAL_UINT(30000, claimed["leaseMs"].as<unsigned int>());
    TEST_ASSERT_EQUAL_STRING("serial", lease.activeOwner(100).c_str());

    const auto heartbeat = parse(dispatchProtocolLine(
        "{\"cmd\":\"heartbeat\"}", st, lease, "serial", false, 200
    ));
    TEST_ASSERT_TRUE(heartbeat["ok"].as<bool>());

    const auto released = parse(dispatchProtocolLine(
        "{\"cmd\":\"release_control\"}", st, lease, "serial", false, 300
    ));
    TEST_ASSERT_TRUE(released["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("", lease.activeOwner(301).c_str());

    const auto expiredHeartbeat = parse(dispatchProtocolLine(
        "{\"cmd\":\"heartbeat\"}", st, lease, "serial", false, 400
    ));
    TEST_ASSERT_FALSE(expiredHeartbeat["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("control_lease_expired", expiredHeartbeat["error"] | "");
}

void test_protocol_dispatch_enforces_source_and_pairing_rules() {
    DeviceState st;
    ControlLease lease;

    const auto wifiCredentials = parse(dispatchProtocolLine(
        "{\"cmd\":\"set_wifi_config\",\"ssid\":\"Aula\",\"password\":\"secret123\",\"openNetwork\":false}",
        st,
        lease,
        "wifi:browser",
        true
    ));
    TEST_ASSERT_EQUAL_STRING("serial_only", wifiCredentials["error"] | "");

    const auto pairingOverWifi = parse(dispatchProtocolLine(
        "{\"cmd\":\"get_pairing_code\"}", st, lease, "wifi:browser", true
    ));
    TEST_ASSERT_EQUAL_STRING("serial_only", pairingOverWifi["error"] | "");

    const auto forcedWifiClaim = parse(dispatchProtocolLine(
        "{\"cmd\":\"claim_control\",\"force\":true}", st, lease, "wifi:browser", true
    ));
    TEST_ASSERT_EQUAL_STRING("not_allowed", forcedWifiClaim["error"] | "");

    const auto wifiMutationWithoutControl = parse(dispatchProtocolLine(
        "{\"cmd\":\"safe_mode\",\"enabled\":true}", st, lease, "wifi:browser", true
    ));
    TEST_ASSERT_EQUAL_STRING("control_required", wifiMutationWithoutControl["error"] | "");

    const auto readOnlyPing = parse(dispatchProtocolLine(
        "{\"cmd\":\"ping\"}", st, lease, "wifi:browser", true
    ));
    TEST_ASSERT_TRUE(readOnlyPing["ok"].as<bool>());

    const auto pairing = parse(dispatchProtocolLine(
        "{\"cmd\":\"get_pairing_code\"}", st, lease, "serial", false, 0, ensureTestPairingCode
    ));
    TEST_ASSERT_TRUE(pairing["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", pairing["pairingCode"] | "");
    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", st.pairingCode.c_str());
}

void test_control_lease_rejects_competing_owner_until_expired() {
    ControlLease lease;
    TEST_ASSERT_TRUE(lease.acquire("wifi", 100));
    TEST_ASSERT_FALSE(lease.acquire("serial", 200));
    TEST_ASSERT_TRUE(lease.renew("wifi", 200));
    TEST_ASSERT_FALSE(lease.acquire("serial", 30199));
    TEST_ASSERT_TRUE(lease.acquire("serial", 30200));
    TEST_ASSERT_EQUAL_STRING("serial", lease.activeOwner(30200).c_str());
}

void test_control_lease_allows_explicit_takeover_and_owner_release() {
    ControlLease lease;
    TEST_ASSERT_TRUE(lease.acquire("wifi", 100));
    TEST_ASSERT_TRUE(lease.acquire("serial", 200, true));
    lease.release("wifi");
    TEST_ASSERT_EQUAL_STRING("serial", lease.activeOwner(200).c_str());
    lease.release("serial");
    TEST_ASSERT_EQUAL_STRING("", lease.activeOwner(201).c_str());
}

void test_set_config_persists_and_pauses() {
    DeviceState st;
    persistedConfig.clear();
    persistSucceeded = true;
    const std::string command = std::string("{\"cmd\":\"set_config\",\"config\":") + validConfig + "}";
    JsonDocument response = parse(handleCommand(command, st, 0, persistConfig));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.configLoaded);
    TEST_ASSERT_TRUE(st.safeMode);
    TEST_ASSERT_TRUE(st.automationEnabled);
    TEST_ASSERT_TRUE(st.sensorStreamEnabled);
    TEST_ASSERT_EQUAL(26, st.buttonPin);
    TEST_ASSERT_EQUAL(25, st.ledPin);
    TEST_ASSERT_EQUAL_STRING(st.configHash.c_str(), response["configHash"] | "");
    TEST_ASSERT_EQUAL_STRING(st.configJson.c_str(), persistedConfig.c_str());
}

void test_configuration_uses_and_preserves_chip_family() {
    DeviceState st;
    st.chipFamily = "ESP32-C3";
    st.boardProfileId = "esp32-c3-devkitm-1-v1-mini-1";
    persistSucceeded = true;
    std::string c3Config = validConfig;
    const size_t buttonPin = c3Config.find("\"signal\":26");
    c3Config.replace(buttonPin, 11, "\"signal\":4");
    const size_t ledPin = c3Config.find("\"signal\":25");
    c3Config.replace(ledPin, 11, "\"signal\":5");
    const std::string command = std::string("{\"cmd\":\"set_config\",\"config\":") + c3Config + "}";

    JsonDocument response = parse(handleCommand(command, st, 0, persistConfig));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("ESP32-C3", st.chipFamily.c_str());
    TEST_ASSERT_EQUAL(4, st.buttonPin);
    TEST_ASSERT_EQUAL(5, st.ledPin);
}

void test_failed_persist_does_not_replace_state() {
    DeviceState st;
    st.configLoaded = false;
    persistSucceeded = false;
    const std::string command = std::string("{\"cmd\":\"set_config\",\"config\":") + validConfig + "}";
    JsonDocument response = parse(handleCommand(command, st, 0, persistConfig));
    TEST_ASSERT_FALSE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("storage_error", response["error"] | "");
    TEST_ASSERT_FALSE(st.configLoaded);
}

void test_configuration_rejects_forbidden_and_input_only_output_pins() {
    DeviceState st;
    std::string errorCode;
    std::string invalidLedPin = validConfig;
    const size_t ledPin = invalidLedPin.find("\"signal\":25");
    invalidLedPin.replace(ledPin, 11, "\"signal\":34");
    TEST_ASSERT_FALSE(loadConfiguration(invalidLedPin, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("pin_not_allowed", errorCode.c_str());

    std::string forbiddenButtonPin = validConfig;
    const size_t buttonPin = forbiddenButtonPin.find("\"signal\":26");
    forbiddenButtonPin.replace(buttonPin, 11, "\"signal\":6");
    TEST_ASSERT_FALSE(loadConfiguration(forbiddenButtonPin, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("pin_not_allowed", errorCode.c_str());
}

void test_button_debounce_toggles_only_on_stable_press() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    updateButtonState(st, false, 0);
    st.safeMode = false;

    updateButtonState(st, true, 10);
    updateButtonState(st, true, 59);
    TEST_ASSERT_FALSE(st.ledOn);
    updateButtonState(st, true, 60);
    TEST_ASSERT_TRUE(st.ledOn);

    updateButtonState(st, false, 70);
    updateButtonState(st, false, 120);
    TEST_ASSERT_TRUE(st.ledOn);
    updateButtonState(st, true, 130);
    updateButtonState(st, true, 180);
    TEST_ASSERT_FALSE(st.ledOn);
}

void test_button_bounce_does_not_trigger_automation() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    updateButtonState(st, false, 0);
    st.safeMode = false;

    updateButtonState(st, true, 10);
    updateButtonState(st, false, 30);
    updateButtonState(st, false, 60);
    TEST_ASSERT_FALSE(st.ledOn);

    updateButtonState(st, true, 80);
    updateButtonState(st, false, 100);
    updateButtonState(st, true, 110);
    updateButtonState(st, true, 160);
    TEST_ASSERT_TRUE(st.ledOn);
}

void test_safe_mode_pauses_automation_and_hash_is_available() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    JsonDocument hash = parse(handleCommand("{\"cmd\":\"get_config_hash\"}", st, 0));
    TEST_ASSERT_TRUE(hash["ok"].as<bool>());
    TEST_ASSERT_TRUE(hash["configLoaded"].as<bool>());
    TEST_ASSERT_EQUAL_STRING(st.configHash.c_str(), hash["configHash"] | "");

    updateButtonState(st, false, 0);
    updateButtonState(st, true, 10);
    updateButtonState(st, true, 60);
    TEST_ASSERT_TRUE(st.ledOn);
    parse(handleCommand("{\"cmd\":\"safe_mode\",\"enabled\":true}", st, 61));
    TEST_ASSERT_TRUE(st.safeMode);
    TEST_ASSERT_FALSE(st.ledOn);
}

void test_hash_is_null_without_loaded_configuration() {
    DeviceState st;
    JsonDocument hash = parse(handleCommand("{\"cmd\":\"get_config_hash\"}", st, 0));
    TEST_ASSERT_TRUE(hash["ok"].as<bool>());
    TEST_ASSERT_FALSE(hash["configLoaded"].as<bool>());
    TEST_ASSERT_TRUE(hash["configHash"].isNull());
}

void test_storage_format_requires_explicit_confirmation() {
    DeviceState st;
    st.boardProfileStored = true;
    JsonDocument missingConfirmation = parse(handleCommand("{\"cmd\":\"format_storage\"}", st, 0, nullptr, formatStorage));
    TEST_ASSERT_FALSE(missingConfirmation["ok"].as<bool>());
    TEST_ASSERT_FALSE(st.storageReady);

    formatSucceeded = true;
    JsonDocument formatted = parse(handleCommand("{\"cmd\":\"format_storage\",\"confirm\":true}", st, 0, nullptr, formatStorage));
    TEST_ASSERT_TRUE(formatted["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.storageReady);
    TEST_ASSERT_FALSE(st.boardProfileStored);
}

void test_strapping_pin_is_allowed_for_explicit_user_choice() {
    DeviceState st;
    std::string errorCode;
    std::string config = validConfig;
    const size_t buttonPin = config.find("\"signal\":26");
    config.replace(buttonPin, 11, "\"signal\":12");
    TEST_ASSERT_TRUE(loadConfiguration(config, st, errorCode));
}

static const char* expandedConfig = R"({
  "schemaVersion":"1.0",
  "device":{"name":"Sensores","wifi":{"enabled":false,"ssid":"","password":""}},
  "peripherals":[
    {"id":"eco","name":"Distancia","type":"ultrasonic","role":"sensor","pins":{"trig":18,"echo":19},"config":{}},
    {"id":"pot","name":"Potenciómetro","type":"potentiometer","role":"sensor","pins":{"signal":32},"config":{}},
    {"id":"luz_ambiente","name":"Luz ambiente","type":"photoresistor","role":"sensor","pins":{"signal":33},"config":{}},
    {"id":"clima","name":"DHT11","type":"dht","role":"sensor","pins":{"signal":4},"config":{}},
    {"id":"servo","name":"Servo","type":"servo","role":"actuator","pins":{"signal":25},"config":{}},
    {"id":"tono","name":"Zumbador","type":"buzzer","role":"actuator","pins":{"signal":26},"config":{}}
  ],
  "automations":[]
})";

static const char* automationConfig = R"({
  "schemaVersion":"1.0",
  "device":{"name":"Automatizaciones","wifi":{"enabled":false,"ssid":"","password":""}},
  "peripherals":[
    {"id":"boton","name":"Boton","type":"button","role":"sensor","pins":{"signal":26},"config":{}},
    {"id":"pot","name":"Pot","type":"potentiometer","role":"sensor","pins":{"signal":32},"config":{}},
    {"id":"clima","name":"Clima","type":"dht","role":"sensor","pins":{"signal":4},"config":{}},
    {"id":"luz","name":"LED","type":"led","role":"actuator","pins":{"signal":25},"config":{}},
    {"id":"servo","name":"Servo","type":"servo","role":"actuator","pins":{"signal":27},"config":{}},
    {"id":"tono","name":"Tono","type":"passive_buzzer","role":"actuator","pins":{"signal":18},"config":{}}
  ],
  "automations":[
    {"id":"regla_a","name":"Condicion y secuencia","enabled":true,"authoringMode":"form",
     "trigger":{"kind":"reading_changed","sourceId":"pot","op":"gt","value":100},
     "conditions":[{"kind":"reading_compare","sourceId":"clima","sourceField":"humidityPct","op":"gte","value":50}],
     "actions":[{"type":"set_led","targetId":"luz","state":true},{"type":"delay","durationMs":100},{"type":"set_servo","targetId":"servo","angle":30}]},
    {"id":"regla_b","name":"Alternar por boton","enabled":true,"authoringMode":"blocks",
     "trigger":{"kind":"reading_changed","sourceId":"boton","op":"eq","value":true},
     "conditions":[],"actions":[{"type":"toggle_led","targetId":"luz"}]}
  ]
})";

static const char* melodyConfig = R"({
  "schemaVersion":"1.0",
  "device":{"name":"Melodia","wifi":{"enabled":false,"ssid":"","password":""}},
  "peripherals":[
    {"id":"pot","name":"Pot","type":"potentiometer","role":"sensor","pins":{"signal":32},"config":{}},
    {"id":"tono","name":"Tono","type":"passive_buzzer","role":"actuator","pins":{"signal":18},"config":{}}
  ],
  "automations":[
    {"id":"melodia","name":"Reproducir","enabled":true,"authoringMode":"code",
     "trigger":{"kind":"reading_changed","sourceId":"pot","op":"gt","value":100},
     "conditions":[],"actions":[{"type":"play_melody","targetId":"tono","rtttl":"escala:d=4,o=5,b=120:c,e,g"}]}
  ]
})";

void test_expanded_components_load_without_button_or_led() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(expandedConfig, st, errorCode));
    TEST_ASSERT_EQUAL(6, st.peripherals.size());
    TEST_ASSERT_EQUAL(-1, st.buttonPin);
    TEST_ASSERT_EQUAL(-1, st.ledPin);
    TEST_ASSERT_EQUAL_STRING("eco", st.peripherals[0].id.c_str());
    TEST_ASSERT_EQUAL(18, st.peripherals[0].trigPin);
    TEST_ASSERT_EQUAL(19, st.peripherals[0].echoPin);
}

void test_multiple_automation_rules_conditions_edges_and_nonblocking_sequences() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(automationConfig, st, errorCode));
    TEST_ASSERT_EQUAL(2, st.automationRules.size());
    TEST_ASSERT_FALSE(st.sensorStreamEnabled);

    st.peripherals[0].hasReading = true;
    st.peripherals[0].booleanReading = false;
    st.peripherals[1].hasReading = true;
    st.peripherals[1].reading = 200;
    st.peripherals[2].hasReading = true;
    st.peripherals[2].humidityPct = 40;
    st.safeMode = false;

    updateAutomationRuntime(st, 0);
    TEST_ASSERT_FALSE(st.peripherals[3].actuatorOn);
    TEST_ASSERT_FALSE(st.automationRules[0].running);

    st.peripherals[0].booleanReading = true;
    st.peripherals[2].humidityPct = 60;
    updateAutomationRuntime(st, 10);
    TEST_ASSERT_FALSE(st.peripherals[3].actuatorOn);
    TEST_ASSERT_TRUE(st.automationRules[0].running);
    TEST_ASSERT_TRUE(st.automationRules[0].waiting);
    TEST_ASSERT_EQUAL(90, st.peripherals[4].servoAngle);

    updateAutomationRuntime(st, 50);
    TEST_ASSERT_EQUAL(90, st.peripherals[4].servoAngle);
    updateAutomationRuntime(st, 110);
    TEST_ASSERT_EQUAL(30, st.peripherals[4].servoAngle);
    TEST_ASSERT_FALSE(st.automationRules[0].running);

    updateAutomationRuntime(st, 111);
    TEST_ASSERT_FALSE(st.peripherals[3].actuatorOn);
    st.peripherals[0].booleanReading = false;
    updateAutomationRuntime(st, 120);
    st.peripherals[0].booleanReading = true;
    updateAutomationRuntime(st, 121);
    TEST_ASSERT_TRUE(st.peripherals[3].actuatorOn);

    st.peripherals[2].humidityPct = 40;
    updateAutomationRuntime(st, 130);
    st.peripherals[2].humidityPct = 60;
    updateAutomationRuntime(st, 131);
    TEST_ASSERT_TRUE(st.automationRules[0].running);
    TEST_ASSERT_EQUAL_UINT32(231, st.automationRules[0].waitUntilMs);
}

void test_rtttl_bounds_and_compact_melody_runtime() {
    unsigned int noteCount = 0;
    unsigned long durationMs = 0;
    TEST_ASSERT_TRUE(validateRtttlMelody("escala:d = 4,o=5,b=120:c,e,g", noteCount, durationMs));
    TEST_ASSERT_EQUAL_UINT(3, noteCount);
    TEST_ASSERT_EQUAL_UINT32(1500, durationMs);

    std::string tooManyNotes = "x:d=4,o=5,b=120:";
    for (int index = 0; index < 65; ++index) {
        if (index) tooManyNotes += ',';
        tooManyNotes += 'c';
    }
    TEST_ASSERT_FALSE(validateRtttlMelody(tooManyNotes, noteCount, durationMs));
    TEST_ASSERT_FALSE(validateRtttlMelody("x:d=1,o=5,b=1:c", noteCount, durationMs));
    TEST_ASSERT_FALSE(validateRtttlMelody(std::string(513, 'x'), noteCount, durationMs));
    std::string unicodeTitle;
    for (int index = 0; index < 250; ++index) unicodeTitle += "é";
    TEST_ASSERT_TRUE(validateRtttlMelody(unicodeTitle + ":d=4,o=5,b=120:c", noteCount, durationMs));

    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(melodyConfig, st, errorCode));
    st.safeMode = false;
    st.peripherals[0].hasReading = true;
    st.peripherals[0].reading = 200;
    updateAutomationRuntime(st, 0);
    TEST_ASSERT_EQUAL_STRING("escala:d=4,o=5,b=120:c,e,g", st.peripherals[1].melodyRtttl.c_str());
    TEST_ASSERT_EQUAL_UINT(523, st.peripherals[1].buzzerFrequencyHz);
    TEST_ASSERT_TRUE(st.automationRules[0].waiting);
    updateAutomationRuntime(st, 500);
    TEST_ASSERT_EQUAL_UINT(659, st.peripherals[1].buzzerFrequencyHz);
}

void test_active_buzzer_beep_is_bounded_and_validated() {
    std::string activeConfig = automationConfig;
    const size_t passiveType = activeConfig.find("\"type\":\"passive_buzzer\"");
    activeConfig.replace(passiveType, std::string("\"type\":\"passive_buzzer\"").size(),
                         "\"type\":\"buzzer\"");
    const std::string toggleAction = "\"actions\":[{\"type\":\"toggle_led\",\"targetId\":\"luz\"}]";
    const size_t toggle = activeConfig.find(toggleAction);
    TEST_ASSERT_NOT_EQUAL(std::string::npos, toggle);
    activeConfig.replace(toggle, toggleAction.size(),
        "\"actions\":[{\"type\":\"set_buzzer\",\"targetId\":\"tono\",\"state\":true,\"durationMs\":50}]");

    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(activeConfig, st, errorCode));
    st.safeMode = false;
    st.peripherals[0].hasReading = true;
    st.peripherals[0].booleanReading = true;
    updateAutomationRuntime(st, 100);
    TEST_ASSERT_TRUE(st.peripherals[5].actuatorOn);
    TEST_ASSERT_EQUAL_UINT32(150, st.peripherals[5].buzzerUntilMs);
    updateAutomationRuntime(st, 149);
    TEST_ASSERT_TRUE(st.peripherals[5].actuatorOn);
    updateAutomationRuntime(st, 150);
    TEST_ASSERT_FALSE(st.peripherals[5].actuatorOn);

    std::string tooLongBeep = activeConfig;
    const size_t duration = tooLongBeep.find("\"durationMs\":50");
    tooLongBeep.replace(duration, std::string("\"durationMs\":50").size(),
                        "\"durationMs\":5001");
    TEST_ASSERT_FALSE(loadConfiguration(tooLongBeep, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("invalid_config", errorCode.c_str());
}

void test_automation_validation_rejects_unsafe_targets_and_oversized_config() {
    std::string invalidTarget = automationConfig;
    const size_t ledTarget = invalidTarget.find("\"targetId\":\"luz\"");
    TEST_ASSERT_NOT_EQUAL(std::string::npos, ledTarget);
    invalidTarget.replace(ledTarget, std::string("\"targetId\":\"luz\"").size(),
                          "\"targetId\":\"pot\"");
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_FALSE(loadConfiguration(invalidTarget, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("invalid_config", errorCode.c_str());

    std::string invalidCooldown = automationConfig;
    const size_t authoringMode = invalidCooldown.find("\"authoringMode\":\"form\"");
    invalidCooldown.insert(authoringMode + std::string("\"authoringMode\":\"form\"").size(),
                           ",\"cooldownMs\":4294967296");
    TEST_ASSERT_FALSE(loadConfiguration(invalidCooldown, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("invalid_config", errorCode.c_str());

    std::string oversized = validConfig;
    oversized.insert(oversized.size() - 1, ",\"padding\":\"" + std::string(16200, 'x') + "\"");
    TEST_ASSERT_TRUE(oversized.size() < 17024);
    TEST_ASSERT_FALSE(loadConfiguration(oversized, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("invalid_config", errorCode.c_str());

    const std::string command = std::string("{\"cmd\":\"set_config\",\"config\":") + oversized + "}";
    const JsonDocument response = parse(handleCommand(command, st, 0, persistConfig));
    TEST_ASSERT_FALSE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("invalid_config", response["error"] | "");
    TEST_ASSERT_FALSE(st.configLoaded);
}

void test_analog_input_requires_adc1_for_selected_profile() {
    DeviceState st;
    st.chipFamily = "ESP32-C3";
    st.boardProfileId = "esp32-c3-devkitm-1-v1-mini-1";
    std::string config = expandedConfig;
    const size_t pin = config.find("\"signal\":32");
    config.replace(pin, 11, "\"signal\":7");
    std::string errorCode;
    TEST_ASSERT_FALSE(loadConfiguration(config, st, errorCode));
    TEST_ASSERT_EQUAL_STRING("pin_not_analog", errorCode.c_str());
}

void test_sensor_stream_and_typed_sensor_readings() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(expandedConfig, st, errorCode));
    st.peripherals[0].hasReading = true;
    st.peripherals[0].reading = 123.4;
    st.peripherals[1].hasReading = true;
    st.peripherals[1].reading = 2048;
    st.peripherals[3].hasReading = true;
    st.peripherals[3].reading = 22;
    st.peripherals[3].humidityPct = 48;

    JsonDocument sensor = parse(handleCommand("{\"cmd\":\"read_sensor\",\"id\":\"eco\"}", st, 0));
    TEST_ASSERT_TRUE(sensor["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("cm", sensor["unit"] | "");
    TEST_ASSERT_FLOAT_WITHIN(0.1, 123.4, sensor["value"].as<double>());

    JsonDocument fastDht = parse(handleCommand("{\"cmd\":\"stream_sensors\",\"enabled\":true,\"periodMs\":500}", st, 0));
    TEST_ASSERT_FALSE(fastDht["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("invalid_config", fastDht["error"] | "");

    st.safeMode = true;
    JsonDocument started = parse(handleCommand("{\"cmd\":\"stream_sensors\",\"enabled\":true,\"periodMs\":1000}", st, 0));
    TEST_ASSERT_TRUE(started["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.sensorStreamEnabled);
    TEST_ASSERT_TRUE(started["enabled"].as<bool>());
    parse(handleCommand("{\"cmd\":\"safe_mode\",\"enabled\":true}", st, 1));
    TEST_ASSERT_TRUE(st.sensorStreamEnabled);
    JsonDocument event = parse(sensorEventJson(st));
    TEST_ASSERT_EQUAL_STRING("sensors", event["event"] | "");
    TEST_ASSERT_FLOAT_WITHIN(0.1, 2048, event["values"]["pot"].as<double>());
    TEST_ASSERT_FLOAT_WITHIN(0.1, 22, event["values"]["clima"]["temperatureC"].as<double>());
    TEST_ASSERT_FLOAT_WITHIN(0.1, 48, event["values"]["clima"]["humidityPct"].as<double>());
}

void test_actuator_tests_are_typed_and_bounded() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(expandedConfig, st, errorCode));
    st.safeMode = true;
    JsonDocument servo = parse(handleCommand("{\"cmd\":\"test_actuator\",\"id\":\"servo\",\"value\":135}", st, 50));
    TEST_ASSERT_TRUE(servo["ok"].as<bool>());
    TEST_ASSERT_EQUAL(135, st.peripherals[4].servoAngle);
    TEST_ASSERT_EQUAL_UINT32(1050, st.peripherals[4].servoTestUntilMs);
    expireActuatorTests(st, 1049);
    TEST_ASSERT_EQUAL(135, st.peripherals[4].servoAngle);
    expireActuatorTests(st, 1050);
    TEST_ASSERT_EQUAL(90, st.peripherals[4].servoAngle);
    TEST_ASSERT_EQUAL_UINT32(0, st.peripherals[4].servoTestUntilMs);

    JsonDocument invalidServo = parse(handleCommand("{\"cmd\":\"test_actuator\",\"id\":\"servo\",\"value\":181}", st, 60));
    TEST_ASSERT_FALSE(invalidServo["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("invalid_config", invalidServo["error"] | "");

    JsonDocument persistentServo = parse(handleCommand(
        "{\"cmd\":\"set_actuator_state\",\"id\":\"servo\",\"value\":135}", st, 70
    ));
    TEST_ASSERT_TRUE(persistentServo["ok"].as<bool>());
    TEST_ASSERT_EQUAL(135, st.peripherals[4].servoAngle);
    TEST_ASSERT_EQUAL_UINT32(0, st.peripherals[4].servoTestUntilMs);
    expireActuatorTests(st, 2000);
    TEST_ASSERT_EQUAL(135, st.peripherals[4].servoAngle);
    DeviceState ledState;
    std::string ledErrorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, ledState, ledErrorCode));
    ledState.safeMode = true;
    JsonDocument persistentLed = parse(handleCommand(
        "{\"cmd\":\"set_actuator_state\",\"id\":\"luz\",\"value\":true}", ledState, 2001
    ));
    TEST_ASSERT_TRUE(persistentLed["ok"].as<bool>());
    TEST_ASSERT_TRUE(ledState.peripherals[1].actuatorOn);
    TEST_ASSERT_TRUE(ledState.ledOn);

    st.safeMode = false;
    JsonDocument activeServo = parse(handleCommand(
        "{\"cmd\":\"set_actuator_state\",\"id\":\"servo\",\"value\":45}", st, 2100
    ));
    TEST_ASSERT_FALSE(activeServo["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("busy", activeServo["error"] | "");
    st.safeMode = true;

    JsonDocument buzzer = parse(handleCommand("{\"cmd\":\"test_actuator\",\"id\":\"tono\",\"value\":true}", st, 100));
    TEST_ASSERT_TRUE(buzzer["ok"].as<bool>());
    TEST_ASSERT_EQUAL_UINT32(280, st.peripherals[5].buzzerUntilMs);

    parse(handleCommand("{\"cmd\":\"safe_mode\",\"enabled\":true}", st, 110));
    TEST_ASSERT_EQUAL(90, st.peripherals[4].servoAngle);
    TEST_ASSERT_EQUAL_UINT32(0, st.peripherals[5].buzzerUntilMs);
}

void test_boot_event_identifies_restart_and_protocol() {
    DeviceState st;
    st.bootId = "0123456789abcdef0123456789abcdef";
    st.resetReason = "brownout";
    JsonDocument event = parse(bootEventJson(st));
    TEST_ASSERT_EQUAL_STRING("boot", event["event"] | "");
    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", event["bootId"] | "");
    TEST_ASSERT_EQUAL_STRING("brownout", event["resetReason"] | "");
    TEST_ASSERT_EQUAL(PROTOCOL_VERSION, event["protocol"].as<int>());

    JsonDocument status = parse(handleCommand("{\"cmd\":\"get_status\"}", st, 0));
    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", status["bootId"] | "");
}

void test_control_busy_reports_remaining_lease() {
    DeviceState st;
    ControlLease lease;
    TEST_ASSERT_TRUE(lease.acquire("wifi:a", 1000));

    JsonDocument busy = parse(dispatchProtocolLine("{\"cmd\":\"claim_control\"}", st, lease, "serial", false, 11000));
    TEST_ASSERT_EQUAL_STRING("busy", busy["error"] | "");
    TEST_ASSERT_EQUAL_STRING("control", busy["scope"] | "");
    TEST_ASSERT_EQUAL_UINT32(20000, busy["retryAfterMs"].as<unsigned long>());

    JsonDocument release = parse(dispatchProtocolLine("{\"cmd\":\"release_control\"}", st, lease, "serial", false, 11000));
    TEST_ASSERT_EQUAL_STRING("control", release["scope"] | "");
    TEST_ASSERT_EQUAL_STRING("wifi:a", lease.activeOwner(11000).c_str());
}

void test_brownout_boot_keeps_circuit_paused_until_explicit_command() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    TEST_ASSERT_FALSE(st.safeMode);
    st.resetReason = "brownout";

    applyBootPowerProtection(st);

    TEST_ASSERT_TRUE(st.safeMode);
    TEST_ASSERT_TRUE(st.powerProtection);
    JsonDocument boot = parse(bootEventJson(st));
    TEST_ASSERT_EQUAL_STRING("boot", boot["event"] | "");
    TEST_ASSERT_EQUAL_STRING("brownout", boot["resetReason"] | "");
    TEST_ASSERT_TRUE(boot["powerProtection"].as<bool>());
    TEST_ASSERT_TRUE(parse(handleCommand("{\"cmd\":\"get_status\"}", st, 0))["powerProtection"].as<bool>());

    parse(handleCommand("{\"cmd\":\"safe_mode\",\"enabled\":true}", st, 0));
    TEST_ASSERT_TRUE(st.powerProtection);
    parse(handleCommand("{\"cmd\":\"safe_mode\",\"enabled\":false}", st, 0));
    TEST_ASSERT_FALSE(st.powerProtection);
    TEST_ASSERT_FALSE(parse(handleCommand("{\"cmd\":\"get_status\"}", st, 0))["powerProtection"].as<bool>());
}

void test_brownout_protection_ends_with_manual_actuator_command() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    st.resetReason = "brownout";
    applyBootPowerProtection(st);

    JsonDocument led = parse(handleCommand("{\"cmd\":\"set_actuator_state\",\"id\":\"luz\",\"value\":true}", st, 0));

    TEST_ASSERT_TRUE(led["ok"].as<bool>());
    TEST_ASSERT_FALSE(st.powerProtection);
}

void test_normal_boot_does_not_enable_power_protection() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    st.resetReason = "power_on";

    applyBootPowerProtection(st);

    TEST_ASSERT_FALSE(st.safeMode);
    TEST_ASSERT_FALSE(st.powerProtection);
    TEST_ASSERT_FALSE(parse(bootEventJson(st))["powerProtection"].as<bool>());
}

void test_configuration_load_preserves_runtime_boot_state() {
    DeviceState st;
    st.bootId = "0123456789abcdef0123456789abcdef";
    st.resetReason = "brownout";
    st.powerProtection = true;
    st.storageReady = true;
    st.pairingCode = "fedcba9876543210fedcba9876543210";
    st.sensorStreamEnabled = true;
    st.sensorStreamPeriodMs = 2000;
    st.nextSensorStreamMs = 3000;
    st.nextSensorSampleMs = 4000;

    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));

    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", st.bootId.c_str());
    TEST_ASSERT_EQUAL_STRING("brownout", st.resetReason.c_str());
    TEST_ASSERT_TRUE(st.powerProtection);
    TEST_ASSERT_TRUE(st.storageReady);
    TEST_ASSERT_EQUAL_STRING("fedcba9876543210fedcba9876543210", st.pairingCode.c_str());
    TEST_ASSERT_TRUE(st.sensorStreamEnabled);
    TEST_ASSERT_EQUAL_UINT32(2000, st.sensorStreamPeriodMs);
    TEST_ASSERT_EQUAL_UINT32(3000, st.nextSensorStreamMs);
    TEST_ASSERT_EQUAL_UINT32(4000, st.nextSensorSampleMs);

    applyBootPowerProtection(st);
    TEST_ASSERT_TRUE(st.safeMode);
    JsonDocument boot = parse(bootEventJson(st));
    TEST_ASSERT_EQUAL_STRING("0123456789abcdef0123456789abcdef", boot["bootId"] | "");
    TEST_ASSERT_EQUAL_STRING("brownout", boot["resetReason"] | "");
    TEST_ASSERT_TRUE(boot["powerProtection"].as<bool>());
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_brownout_boot_keeps_circuit_paused_until_explicit_command);
    RUN_TEST(test_brownout_protection_ends_with_manual_actuator_command);
    RUN_TEST(test_normal_boot_does_not_enable_power_protection);
    RUN_TEST(test_configuration_load_preserves_runtime_boot_state);
    RUN_TEST(test_boot_event_identifies_restart_and_protocol);
    RUN_TEST(test_control_busy_reports_remaining_lease);
    RUN_TEST(test_ping);
    RUN_TEST(test_get_status);
    RUN_TEST(test_wifi_status_never_returns_credentials);
    RUN_TEST(test_wifi_config_persists_and_preserves_saved_password);
    RUN_TEST(test_wifi_scan_results_are_paginated);
    RUN_TEST(test_wifi_scan_command_lifecycle);
    RUN_TEST(test_wifi_ssid_sanitizes_invalid_bytes);
    RUN_TEST(test_wifi_config_requires_password_or_explicit_open_network);
    RUN_TEST(test_board_profile_is_family_checked_and_persisted);
    RUN_TEST(test_get_runtime_state_reports_debounced_button_and_led);
    RUN_TEST(test_get_runtime_state_requires_configuration);
    RUN_TEST(test_get_config_returns_loaded_configuration);
    RUN_TEST(test_bad_json);
    RUN_TEST(test_handle_command_reuses_parsed_request);
    RUN_TEST(test_unknown_and_unimplemented);
    RUN_TEST(test_sha256_known_vector);
    RUN_TEST(test_hmac_sha256_matches_standard_vector);
    RUN_TEST(test_control_lease_rejects_competing_owner_until_expired);
    RUN_TEST(test_control_lease_allows_explicit_takeover_and_owner_release);
    RUN_TEST(test_protocol_dispatch_handles_control_commands);
    RUN_TEST(test_protocol_dispatch_enforces_source_and_pairing_rules);
    RUN_TEST(test_set_config_persists_and_pauses);
    RUN_TEST(test_configuration_uses_and_preserves_chip_family);
    RUN_TEST(test_failed_persist_does_not_replace_state);
    RUN_TEST(test_configuration_rejects_forbidden_and_input_only_output_pins);
    RUN_TEST(test_button_debounce_toggles_only_on_stable_press);
    RUN_TEST(test_button_bounce_does_not_trigger_automation);
    RUN_TEST(test_safe_mode_pauses_automation_and_hash_is_available);
    RUN_TEST(test_hash_is_null_without_loaded_configuration);
    RUN_TEST(test_storage_format_requires_explicit_confirmation);
    RUN_TEST(test_strapping_pin_is_allowed_for_explicit_user_choice);
    RUN_TEST(test_expanded_components_load_without_button_or_led);
    RUN_TEST(test_multiple_automation_rules_conditions_edges_and_nonblocking_sequences);
    RUN_TEST(test_rtttl_bounds_and_compact_melody_runtime);
    RUN_TEST(test_active_buzzer_beep_is_bounded_and_validated);
    RUN_TEST(test_automation_validation_rejects_unsafe_targets_and_oversized_config);
    RUN_TEST(test_analog_input_requires_adc1_for_selected_profile);
    RUN_TEST(test_sensor_stream_and_typed_sensor_readings);
    RUN_TEST(test_actuator_tests_are_typed_and_bounded);
    return UNITY_END();
}
