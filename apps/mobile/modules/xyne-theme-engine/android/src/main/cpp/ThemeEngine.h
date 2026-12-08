#pragma once

#include <jsi/jsi.h>

namespace xyne {

/**
 * Installs `global.__xyneThemeEngine` on the JS runtime. Call on the JS thread.
 * Returns false when Fabric's UIManager isn't reachable from this runtime.
 */
bool installThemeEngine(facebook::jsi::Runtime &runtime);

} // namespace xyne
