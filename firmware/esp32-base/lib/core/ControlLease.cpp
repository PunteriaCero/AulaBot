#include "ControlLease.h"

bool ControlLease::acquire(const std::string& owner, unsigned long nowMs, bool force) {
    if (owner.empty()) return false;
    if (!owner_.empty() && static_cast<long>(nowMs - expiresAtMs_) >= 0) owner_.clear();
    if (owner_.empty() || owner_ == owner || force) {
        owner_ = owner;
        expiresAtMs_ = nowMs + kDurationMs;
        return true;
    }
    return false;
}

bool ControlLease::renew(const std::string& owner, unsigned long nowMs) {
    if (!owns(owner, nowMs)) return false;
    expiresAtMs_ = nowMs + kDurationMs;
    return true;
}

bool ControlLease::owns(const std::string& owner, unsigned long nowMs) {
    if (owner_.empty() || static_cast<long>(nowMs - expiresAtMs_) >= 0) {
        owner_.clear();
        return false;
    }
    return owner_ == owner;
}

void ControlLease::release(const std::string& owner) {
    if (owner_ == owner) owner_.clear();
}

std::string ControlLease::activeOwner(unsigned long nowMs) {
    if (!owner_.empty() && static_cast<long>(nowMs - expiresAtMs_) >= 0) owner_.clear();
    return owner_;
}

unsigned long ControlLease::remainingMs(unsigned long nowMs) {
    if (activeOwner(nowMs).empty()) return 0;
    return expiresAtMs_ - nowMs;
}
