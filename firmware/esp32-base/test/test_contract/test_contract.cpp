// Ejecuta el contrato compartido packages/schema/contract/protocol.json contra la lógica real del firmware.
#include <ArduinoJson.h>
#include <unity.h>
#include <fstream>
#include <sstream>
#include <string>
#include "ControlLease.h"
#include "Protocol.h"

void setUp() {}
void tearDown() {}

static bool persistConfig(const std::string&) { return true; }
static bool persistBoardProfile(const std::string&) { return true; }
static bool formatStorage() { return true; }
static bool ensurePairingCode(std::string& pairingCode) {
    if (pairingCode.empty()) pairingCode = "0123456789abcdef0123456789abcdef";
    return true;
}

static std::string readFile(const std::string& path) {
    std::ifstream file(path);
    if (!file) return "";
    std::stringstream content;
    content << file.rdbuf();
    return content.str();
}

static std::string loadContract() {
    const std::string source = __FILE__;
    const size_t slash = source.find_last_of("/\\");
    const std::string testDir = slash == std::string::npos ? "." : source.substr(0, slash);
    for (const std::string& candidate : {
             testDir + "/../../../../packages/schema/contract/protocol.json",
             std::string("../../packages/schema/contract/protocol.json"),
         }) {
        const std::string content = readFile(candidate);
        if (!content.empty()) return content;
    }
    return "";
}

static JsonDocument contract;
static bool contractLoaded = false;

static std::string dispatch(
    JsonVariantConst request,
    DeviceState& state,
    ControlLease& lease,
    const std::string& owner
) {
    JsonDocument resolved;
    resolved.set(request);
    if (resolved["config"] == "$config") resolved["config"] = contract["config"];
    return dispatchProtocolCommand(
        resolved, state, lease, owner, false, 1000,
        persistConfig, formatStorage, persistBoardProfile, ensurePairingCode
    );
}

static std::string serializeValue(JsonVariantConst value) {
    std::string out;
    serializeJson(value, out);
    return out;
}

void test_contract_is_readable() {
    TEST_ASSERT_TRUE_MESSAGE(contractLoaded, "No se pudo leer packages/schema/contract/protocol.json");
    TEST_ASSERT_EQUAL_INT(contract["protocolVersion"].as<int>(), PROTOCOL_VERSION);
}

void test_firmware_knows_every_contract_command() {
    for (JsonPairConst command : contract["commands"].as<JsonObjectConst>()) {
        const std::string name = command.key().c_str();
        DeviceState state;
        state.storageReady = true;
        ControlLease lease;
        JsonDocument request;
        request["cmd"] = name;
        JsonDocument response;
        deserializeJson(response, dispatch(request.as<JsonVariantConst>(), state, lease, "serial"));
        TEST_ASSERT_TRUE_MESSAGE(response["error"] != "unknown_cmd", name.c_str());
        TEST_ASSERT_EQUAL_MESSAGE(
            command.value()["readOnly"].as<bool>(),
            isReadOnlyCommand(name),
            name.c_str()
        );
    }
}

void test_contract_cases() {
    for (JsonObjectConst testCase : contract["cases"].as<JsonArrayConst>()) {
        const std::string name = testCase["name"].as<const char*>();
        DeviceState state;
        state.storageReady = true;
        ControlLease lease;
        for (JsonObjectConst step : testCase["steps"].as<JsonArrayConst>()) {
            dispatch(step["request"], state, lease, step["as"] == "other" ? "other" : "serial");
        }
        JsonDocument response;
        const std::string reply = dispatch(testCase["request"], state, lease, "serial");
        TEST_ASSERT_FALSE_MESSAGE(deserializeJson(response, reply), name.c_str());
        for (JsonPairConst expected : testCase["expect"].as<JsonObjectConst>()) {
            const std::string message = name + " · " + expected.key().c_str() + " · " + reply;
            TEST_ASSERT_EQUAL_STRING_MESSAGE(
                serializeValue(expected.value()).c_str(),
                serializeValue(response[expected.key()]).c_str(),
                message.c_str()
            );
        }
    }
}

int main() {
    UNITY_BEGIN();
    const std::string content = loadContract();
    contractLoaded = !content.empty() && !deserializeJson(contract, content);
    RUN_TEST(test_contract_is_readable);
    if (contractLoaded) {
        RUN_TEST(test_firmware_knows_every_contract_command);
        RUN_TEST(test_contract_cases);
    }
    return UNITY_END();
}
