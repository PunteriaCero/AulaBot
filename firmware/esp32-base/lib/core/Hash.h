#pragma once

#include <string>

std::string sha256Hex(const std::string& input);
std::string hmacSha256Hex(const std::string& key, const std::string& message);
