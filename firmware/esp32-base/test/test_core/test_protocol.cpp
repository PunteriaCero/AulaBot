#include <ArduinoJson.h>
#include <unity.h>
#include "Hash.h"
#include "Protocol.h"

void setUp() {}
void tearDown() {}

static bool persistSucceeded = true;
static std::string persistedConfig;
static bool formatSucceeded = true;

static bool persistConfig(const std::string& configJson) {
    persistedConfig = configJson;
    return persistSucceeded;
}

static bool formatStorage() {
    return formatSucceeded;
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

void test_ping() {
    DeviceState st;
    auto r = parse(handleCommand("{\"cmd\":\"ping\"}", st, 0));
    TEST_ASSERT_TRUE(r["ok"].as<bool>());
    TEST_ASSERT_TRUE(r["pong"].as<bool>());
}

void test_get_status() {
    DeviceState st;
    st.chipFamily = "ESP32-S3";
    st.safeMode = true;
    auto r = parse(handleCommand("{\"cmd\":\"get_status\"}", st, 1234));
    TEST_ASSERT_TRUE(r["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("1.0", r["schemaVersion"] | "");
    TEST_ASSERT_EQUAL_STRING("ESP32-S3", r["chipFamily"] | "");
    TEST_ASSERT_TRUE(r["safeMode"].as<bool>());
    TEST_ASSERT_EQUAL_UINT32(1234, r["uptimeMs"].as<uint32_t>());
}

void test_get_runtime_state_reports_debounced_button_and_led() {
    DeviceState st;
    std::string errorCode;
    TEST_ASSERT_TRUE(loadConfiguration(validConfig, st, errorCode));
    updateButtonState(st, false, 0);
    updateButtonState(st, true, 10);
    updateButtonState(st, true, 60);

    auto response = parse(handleCommand("{\"cmd\":\"get_runtime_state\"}", st, 60));
    TEST_ASSERT_TRUE(response["ok"].as<bool>());
    TEST_ASSERT_TRUE(response["buttonPressed"].as<bool>());
    TEST_ASSERT_TRUE(response["ledOn"].as<bool>());
}

void test_get_runtime_state_requires_configuration() {
    DeviceState st;
    auto response = parse(handleCommand("{\"cmd\":\"get_runtime_state\"}", st, 0));
    TEST_ASSERT_FALSE(response["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("invalid_config", response["error"] | "");
}

void test_bad_json() {
    DeviceState st;
    auto r = parse(handleCommand("{no es json", st, 0));
    TEST_ASSERT_FALSE(r["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("bad_json", r["error"] | "");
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
    TEST_ASSERT_EQUAL(26, st.buttonPin);
    TEST_ASSERT_EQUAL(25, st.ledPin);
    TEST_ASSERT_EQUAL_STRING(st.configHash.c_str(), response["configHash"] | "");
    TEST_ASSERT_EQUAL_STRING(st.configJson.c_str(), persistedConfig.c_str());
}

void test_configuration_uses_and_preserves_chip_family() {
    DeviceState st;
    st.chipFamily = "ESP32-C3";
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
    JsonDocument missingConfirmation = parse(handleCommand("{\"cmd\":\"format_storage\"}", st, 0, nullptr, formatStorage));
    TEST_ASSERT_FALSE(missingConfirmation["ok"].as<bool>());
    TEST_ASSERT_FALSE(st.storageReady);

    formatSucceeded = true;
    JsonDocument formatted = parse(handleCommand("{\"cmd\":\"format_storage\",\"confirm\":true}", st, 0, nullptr, formatStorage));
    TEST_ASSERT_TRUE(formatted["ok"].as<bool>());
    TEST_ASSERT_TRUE(st.storageReady);
}

void test_strapping_pin_is_allowed_for_explicit_user_choice() {
    DeviceState st;
    std::string errorCode;
    std::string config = validConfig;
    const size_t buttonPin = config.find("\"signal\":26");
    config.replace(buttonPin, 11, "\"signal\":12");
    TEST_ASSERT_TRUE(loadConfiguration(config, st, errorCode));
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_ping);
    RUN_TEST(test_get_status);
    RUN_TEST(test_get_runtime_state_reports_debounced_button_and_led);
    RUN_TEST(test_get_runtime_state_requires_configuration);
    RUN_TEST(test_bad_json);
    RUN_TEST(test_unknown_and_unimplemented);
    RUN_TEST(test_sha256_known_vector);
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
    return UNITY_END();
}
