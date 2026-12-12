#include <ArduinoJson.h>
#include <unity.h>
#include "Protocol.h"

void setUp() {}
void tearDown() {}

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
    st.safeMode = true;
    auto r = parse(handleCommand("{\"cmd\":\"get_status\"}", st, 1234));
    TEST_ASSERT_TRUE(r["ok"].as<bool>());
    TEST_ASSERT_EQUAL_STRING("1.0", r["schemaVersion"] | "");
    TEST_ASSERT_TRUE(r["safeMode"].as<bool>());
    TEST_ASSERT_EQUAL_UINT32(1234, r["uptimeMs"].as<uint32_t>());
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
    TEST_ASSERT_EQUAL_STRING("not_implemented", parse(handleCommand("{\"cmd\":\"set_config\"}", st, 0))["error"] | "");
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_ping);
    RUN_TEST(test_get_status);
    RUN_TEST(test_bad_json);
    RUN_TEST(test_unknown_and_unimplemented);
    return UNITY_END();
}
