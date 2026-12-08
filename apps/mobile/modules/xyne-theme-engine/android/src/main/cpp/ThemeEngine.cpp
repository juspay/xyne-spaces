#include "ThemeEngine.h"

#include <algorithm>
#include <array>
#include <chrono>
#include <cstring>
#include <memory>
#include <mutex>
#include <optional>
#include <unordered_map>
#include <unordered_set>
#include <vector>

#include <folly/dynamic.h>
#include <react/renderer/bridging/bridging.h>
#include <react/renderer/components/root/RootShadowNode.h>
#include <react/renderer/components/text/ParagraphProps.h>
#include <react/renderer/components/text/TextProps.h>
#include <react/renderer/components/view/ViewProps.h>
#include <react/renderer/core/PropsParserContext.h>
#include <react/renderer/core/ShadowNodeFamily.h>
#include <react/renderer/mounting/ShadowTree.h>
#include <react/renderer/uimanager/UIManager.h>
#include <react/renderer/uimanager/UIManagerBinding.h>
#include <react/renderer/uimanager/UIManagerCommitHook.h>

using namespace facebook;
using namespace facebook::react;

namespace xyne {
namespace {

/**
 * The colour props the engine can keep current. The order is the JS side's
 * prop ids, so it only ever grows at the end.
 */
enum class Prop : uint8_t {
  Color,
  BackgroundColor,
  BorderColor,
  BorderLeftColor,
  BorderRightColor,
  BorderTopColor,
  BorderBottomColor,
  BorderStartColor,
  BorderEndColor,
  BorderBlockColor,
  BorderBlockStartColor,
  BorderBlockEndColor,
  ShadowColor,
  OutlineColor,
  TextDecorationColor,
  TextShadowColor,
  /** An Android ripple's colour, inside `nativeBackgroundAndroid`. */
  RippleColor,
  Count,
};

constexpr std::array<const char *, static_cast<size_t>(Prop::Count)> kPropNames{
    "color",
    "backgroundColor",
    "borderColor",
    "borderLeftColor",
    "borderRightColor",
    "borderTopColor",
    "borderBottomColor",
    "borderStartColor",
    "borderEndColor",
    "borderBlockColor",
    "borderBlockStartColor",
    "borderBlockEndColor",
    "shadowColor",
    "outlineColor",
    "textDecorationColor",
    "textShadowColor",
    "nativeBackgroundAndroid",
};

/** A colour, or none: the prop goes back to its default. */
struct Colour {
  bool set = false;
  int32_t argb = 0;

  SharedColor shared() const {
    return set ? SharedColor(argb) : SharedColor();
  }

  folly::dynamic raw() const {
    return set ? folly::dynamic(argb) : folly::dynamic(nullptr);
  }
};

bool sameBorder(const std::optional<SharedColor> &edge, const Colour &want) {
  return want.set ? edge.has_value() && *edge == want.shared() : !edge.has_value();
}

/**
 * A text node's attributes, or null for any other node. Found by component
 * name: `BaseTextProps` has no virtual methods, so its type info isn't shared
 * with React Native's library and a `dynamic_cast` to it fails.
 */
const TextAttributes *textAttributesOf(const ShadowNode &node) {
  const char *name = node.getComponentName();
  if (std::strcmp(name, "Paragraph") == 0) {
    return &static_cast<const ParagraphProps &>(*node.getProps()).textAttributes;
  }
  if (std::strcmp(name, "Text") == 0) {
    return &static_cast<const TextProps &>(*node.getProps()).textAttributes;
  }
  return nullptr;
}

enum class Shows { Yes, No, Unknown };

Shows showsIf(bool same) {
  return same ? Shows::Yes : Shows::No;
}

bool isSvg(const ShadowNode &node) {
  return std::strncmp(node.getComponentName(), "RNSVG", 5) == 0;
}

/**
 * An SVG node's `color` — the `currentColor` its shapes inherit. Its props
 * are react-native-svg's own classes, so it's read from the raw props the
 * node was last given: Unknown when those didn't carry it.
 */
Shows svgShows(const ShadowNode &node, const Colour &want) {
#ifdef RN_SERIALIZABLE_STATE
  const auto &raw = node.getProps()->rawProps;
  if (raw.isObject()) {
    auto it = raw.find("color");
    if (it != raw.items().end()) {
      if (it->second.isNumber()) {
        return showsIf(want.set && static_cast<int32_t>(it->second.asInt()) == want.argb);
      }
      return showsIf(!want.set && it->second.isNull());
    }
  }
#endif
  return Shows::Unknown;
}

/**
 * Whether a node already shows `want` for `prop`. A node whose props don't
 * carry the prop can't show it either way, so it counts as showing it.
 */
Shows shows(const ShadowNode &node, Prop prop, const Colour &want) {
  const auto &props = node.getProps();
  switch (prop) {
    case Prop::Color:
    case Prop::TextDecorationColor:
    case Prop::TextShadowColor: {
      auto text = textAttributesOf(node);
      if (text == nullptr) {
        return prop == Prop::Color && isSvg(node) ? svgShows(node, want) : Shows::Yes;
      }
      const auto &attributes = *text;
      const auto &have = prop == Prop::Color ? attributes.foregroundColor
          : prop == Prop::TextDecorationColor ? attributes.textDecorationColor
                                              : attributes.textShadowColor;
      return showsIf(have == want.shared());
    }
    default:
      break;
  }

  auto view = dynamic_cast<const ViewProps *>(props.get());
  if (view == nullptr) {
    return Shows::Yes;
  }
  const auto &borders = view->borderColors;
  switch (prop) {
    case Prop::BackgroundColor:
      return showsIf(view->backgroundColor == want.shared());
    case Prop::BorderColor:
      return showsIf(sameBorder(borders.all, want));
    case Prop::BorderLeftColor:
      return showsIf(sameBorder(borders.left, want));
    case Prop::BorderRightColor:
      return showsIf(sameBorder(borders.right, want));
    case Prop::BorderTopColor:
      return showsIf(sameBorder(borders.top, want));
    case Prop::BorderBottomColor:
      return showsIf(sameBorder(borders.bottom, want));
    case Prop::BorderStartColor:
      return showsIf(sameBorder(borders.start, want));
    case Prop::BorderEndColor:
      return showsIf(sameBorder(borders.end, want));
    case Prop::BorderBlockColor:
      return showsIf(sameBorder(borders.block, want));
    case Prop::BorderBlockStartColor:
      return showsIf(sameBorder(borders.blockStart, want));
    case Prop::BorderBlockEndColor:
      return showsIf(sameBorder(borders.blockEnd, want));
    case Prop::ShadowColor:
      return showsIf(view->shadowColor == want.shared());
    case Prop::OutlineColor:
      return showsIf(view->outlineColor == want.shared());
    case Prop::RippleColor: {
      // A view with no ripple has no ripple colour to keep.
      const auto &background = view->nativeBackground;
      if (!background.has_value() || background->kind != NativeDrawable::Kind::Ripple) {
        return Shows::Yes;
      }
      const auto &have = background->ripple.color;
      return showsIf(want.set ? have.has_value() && *have == want.shared() : !have.has_value());
    }
    default:
      return Shows::Yes;
  }
}

/** The raw value that gives `node` `want` for `prop`. */
folly::dynamic rawValue(const ShadowNode &node, Prop prop, const Colour &want) {
  if (prop != Prop::RippleColor) {
    return want.raw();
  }
  // The whole ripple is one prop: keep its shape, change its colour.
  const auto &ripple = static_cast<const ViewProps &>(*node.getProps()).nativeBackground->ripple;
  folly::dynamic value = folly::dynamic::object("type", "RippleAndroid")("borderless", ripple.borderless);
  if (want.set) {
    value["color"] = want.argb;
  }
  if (ripple.rippleRadius.has_value()) {
    value["rippleRadius"] = *ripple.rippleRadius;
  }
  if (ripple.alpha.has_value()) {
    value["alpha"] = *ripple.alpha;
  }
  return value;
}

/** One prop of a view, showing the colour in one slot. */
struct Binding {
  Prop prop;
  uint32_t slot;
};

struct Entry {
  std::shared_ptr<const ShadowNodeFamily> family;
  std::vector<Binding> bindings;
};

struct Counters {
  size_t commits = 0;
  size_t cloned = 0;
};

/** Which views to look at while refreshing. */
enum class Scope {
  /** Every bound view on a changed slot, and every view bound stale. */
  Pending,
  /** Every bound view in the nodes a React commit changed. */
  Changed,
};

/**
 * Keeps bound views showing the colours in their slots.
 *
 * Views bind props to slots; a theme change writes new colours into slots
 * and `apply` commits them to every view bound to a changed slot, in one
 * commit per surface, without React.
 *
 * React doesn't know about those commits. Its later commits are built from
 * its own copies of the views, which may still carry the colours React last
 * rendered — when a component inside re-renders with props from before the
 * change, say a pressable's own press state. So every React commit is
 * checked too, but only the nodes it changed: any bound view there showing
 * something other than its slots gets them back before the commit lands.
 */
class Engine : public UIManagerCommitHook {
 public:
  explicit Engine(UIManager &uiManager) : uiManager_(uiManager) {}

  void commitHookWasRegistered(const UIManager &) noexcept override {}
  void commitHookWasUnregistered(const UIManager &) noexcept override {}

  RootShadowNode::Unshared shadowTreeWillCommit(
      const ShadowTree &shadowTree,
      const RootShadowNode::Shared &oldRoot,
      const RootShadowNode::Unshared &newRoot,
      const ShadowTreeCommitOptions &options) noexcept override {
    // Only React builds from its own copies. Every other commit — ours,
    // animations — starts from the committed tree, which is current.
    if (options.source != ShadowTreeCommitSource::React) {
      return newRoot;
    }
    auto refreshed = refresh(oldRoot.get(), *newRoot, shadowTree.getSurfaceId(), Scope::Changed, hookCounters_);
    return refreshed ? refreshed : newRoot;
  }

  /**
   * Binds props of a view to slots. A view can be bound from more than one
   * place — its classes, and a colour its component reads — so each binding
   * replaces only an earlier one for the same prop.
   */
  void bind(const std::shared_ptr<const ShadowNodeFamily> &family, const std::vector<Binding> &bindings, bool stale) {
    std::lock_guard lock(mutex_);
    auto key = family.get();
    auto &entry = entries_[key];
    entry.family = family;
    for (const auto &binding : bindings) {
      auto it = std::find_if(entry.bindings.begin(), entry.bindings.end(), [&](const Binding &existing) {
        return existing.prop == binding.prop;
      });
      if (it != entry.bindings.end()) {
        *it = binding;
      } else {
        entry.bindings.push_back(binding);
      }
    }
    if (stale) {
      staleFamilies_.insert(key);
    }
  }

  /** Unbinds the given props of a view, and forgets the view once none is left. */
  void unbind(const ShadowNodeFamily *family, const std::vector<Prop> &props) {
    std::lock_guard lock(mutex_);
    auto it = entries_.find(family);
    if (it == entries_.end()) {
      return;
    }
    auto &bindings = it->second.bindings;
    bindings.erase(
        std::remove_if(
            bindings.begin(),
            bindings.end(),
            [&](const Binding &binding) { return std::find(props.begin(), props.end(), binding.prop) != props.end(); }),
        bindings.end());
    if (bindings.empty()) {
      entries_.erase(it);
      staleFamilies_.erase(family);
    }
  }

  /**
   * Writes a slot; `std::nullopt` forgets it, so its views are left alone.
   * `changed`: views may show its old colour, so `apply` checks them.
   */
  void setSlot(uint32_t slot, std::optional<Colour> colour, bool changed) {
    std::lock_guard lock(mutex_);
    if (slot >= slots_.size()) {
      slots_.resize(slot + 1);
      knownSlots_.resize(slot + 1, false);
      changedSlots_.resize(slot + 1, false);
    }
    knownSlots_[slot] = colour.has_value();
    slots_[slot] = colour.value_or(Colour{});
    if (changed && colour.has_value()) {
      changedSlots_[slot] = true;
      anySlotChanged_ = true;
    }
  }

  /** Commits changed slots and stale views to every surface. */
  Counters apply() {
    {
      std::lock_guard lock(mutex_);
      if (!anySlotChanged_ && staleFamilies_.empty()) {
        return {};
      }
    }
    Counters counters;
    uiManager_.getShadowTreeRegistry().enumerate([&](const ShadowTree &tree, bool & /*stop*/) {
      tree.commit(
          [&](const RootShadowNode &oldRoot) -> RootShadowNode::Unshared {
            return refresh(nullptr, oldRoot, tree.getSurfaceId(), Scope::Pending, counters);
          },
          ShadowTreeCommitOptions{
              .enableStateReconciliation = false,
              .mountSynchronously = true,
              .source = ShadowTreeCommitSource::Unknown,
          });
    });
    std::lock_guard lock(mutex_);
    std::fill(changedSlots_.begin(), changedSlots_.end(), false);
    anySlotChanged_ = false;
    staleFamilies_.clear();
    return counters;
  }

  Counters hookCounters() {
    std::lock_guard lock(mutex_);
    return hookCounters_;
  }

  size_t size() {
    std::lock_guard lock(mutex_);
    return entries_.size();
  }

 private:
  using Stale = std::unordered_map<const ShadowNodeFamily *, folly::dynamic>;

  /** Adds `node`'s props that don't show their slots to `stale`. Holds the lock. */
  void check(const ShadowNode &node, Scope scope, Stale &stale) {
    auto it = entries_.find(&node.getFamily());
    if (it == entries_.end()) {
      return;
    }
    const auto &entry = it->second;
    bool wholeView = scope == Scope::Changed || staleFamilies_.count(it->first) > 0;
    folly::dynamic props = folly::dynamic::object();
    for (const auto &binding : entry.bindings) {
      if (binding.slot >= slots_.size() || !knownSlots_[binding.slot]) {
        continue;
      }
      if (!wholeView && !changedSlots_[binding.slot]) {
        continue;
      }
      const auto &want = slots_[binding.slot];
      auto showing = shows(node, binding.prop, want);
      // What can't be read is written when its slot changes, and left to
      // React otherwise: React renders the current colour too.
      if (showing == Shows::No || (showing == Shows::Unknown && scope == Scope::Pending)) {
        props[kPropNames[static_cast<size_t>(binding.prop)]] = rawValue(node, binding.prop, want);
      }
    }
    if (!props.empty()) {
      stale[it->first] = std::move(props);
    }
  }

  /** Every node under `node`. Holds the lock. */
  void checkAll(const ShadowNode &node, Scope scope, Stale &stale) {
    check(node, scope, stale);
    for (const auto &child : node.getChildren()) {
      checkAll(*child, scope, stale);
    }
  }

  /**
   * The nodes `newNode` has that `oldNode` didn't: a node is shared between
   * the two trees unless the commit changed it, so only changed paths and
   * new subtrees are walked. Holds the lock.
   */
  void checkChanged(const ShadowNode *oldNode, const ShadowNode &newNode, Stale &stale) {
    if (oldNode == &newNode) {
      return;
    }
    if (oldNode == nullptr) {
      checkAll(newNode, Scope::Changed, stale);
      return;
    }
    check(newNode, Scope::Changed, stale);
    const auto &oldChildren = oldNode->getChildren();
    const auto &newChildren = newNode.getChildren();
    for (size_t i = 0; i < newChildren.size(); i++) {
      const auto &child = newChildren[i];
      // Children rarely move, so the same index is nearly always the same
      // view. One that moved is walked whole, as if new.
      const ShadowNode *previous = nullptr;
      if (i < oldChildren.size() && &oldChildren[i]->getFamily() == &child->getFamily()) {
        previous = oldChildren[i].get();
      }
      checkChanged(previous, *child, stale);
    }
  }

  /**
   * A copy of `root` with every stale bound view in scope given its slots'
   * colours, or null when nothing in scope is stale.
   */
  RootShadowNode::Unshared refresh(
      const ShadowNode *oldRoot,
      const RootShadowNode &root,
      SurfaceId surfaceId,
      Scope scope,
      Counters &counters) {
    Stale stale;
    {
      std::lock_guard lock(mutex_);
      counters.commits += 1;
      if (entries_.empty()) {
        return nullptr;
      }
      if (scope == Scope::Changed) {
        checkChanged(oldRoot, root, stale);
      } else {
        checkAll(root, scope, stale);
      }
    }
    if (stale.empty()) {
      return nullptr;
    }

    std::unordered_set<std::shared_ptr<const ShadowNodeFamily>> families;
    families.reserve(stale.size());
    {
      std::lock_guard lock(mutex_);
      for (const auto &[key, _] : stale) {
        auto it = entries_.find(key);
        if (it != entries_.end()) {
          families.insert(it->second.family);
        }
      }
    }

    auto contextContainer = uiManager_.getContextContainer();
    PropsParserContext parserContext{surfaceId, *contextContainer};
    auto cloned = root.cloneMultiple(
        families, [&](const ShadowNode &oldNode, const ShadowNodeFragment &fragment) -> std::shared_ptr<ShadowNode> {
          auto it = stale.find(&oldNode.getFamily());
          if (it != stale.end()) {
            auto props = oldNode.getComponentDescriptor().cloneProps(
                parserContext, oldNode.getProps(), RawProps(it->second));
            return oldNode.clone({.props = props, .children = fragment.children});
          }
          // A paragraph lays its text out from its children. Passing its
          // props marks it for layout, so a recoloured span inside shows.
          if (std::strcmp(oldNode.getComponentName(), "Paragraph") == 0) {
            return oldNode.clone({.props = oldNode.getProps(), .children = fragment.children});
          }
          return oldNode.clone({.props = ShadowNodeFragment::propsPlaceholder(), .children = fragment.children});
        });
    if (cloned == nullptr) {
      return nullptr;
    }
    counters.cloned += families.size();
    return std::static_pointer_cast<RootShadowNode>(cloned);
  }

  UIManager &uiManager_;
  std::mutex mutex_;
  std::unordered_map<const ShadowNodeFamily *, Entry> entries_;
  std::unordered_set<const ShadowNodeFamily *> staleFamilies_;
  std::vector<Colour> slots_;
  std::vector<bool> knownSlots_;
  std::vector<bool> changedSlots_;
  bool anySlotChanged_ = false;
  Counters hookCounters_;
};

std::shared_ptr<Engine> engine;

std::shared_ptr<const ShadowNode> nodeFrom(jsi::Runtime &rt, const jsi::Value &value) {
  return Bridging<std::shared_ptr<const ShadowNode>>::fromJs(rt, value);
}

/** A number is a colour, null is none, anything else forgets the slot. */
std::optional<Colour> colourFrom(const jsi::Value &value) {
  if (value.isNumber()) {
    return Colour{.set = true, .argb = static_cast<int32_t>(static_cast<int64_t>(value.asNumber()))};
  }
  if (value.isNull()) {
    return Colour{};
  }
  return std::nullopt;
}

jsi::Value countersToJs(jsi::Runtime &rt, const Counters &counters, double ms) {
  jsi::Object result(rt);
  result.setProperty(rt, "commits", static_cast<double>(counters.commits));
  result.setProperty(rt, "cloned", static_cast<double>(counters.cloned));
  result.setProperty(rt, "ms", ms);
  return result;
}

void defineFunction(
    jsi::Runtime &rt,
    jsi::Object &target,
    const char *name,
    unsigned int argc,
    jsi::HostFunctionType body) {
  target.setProperty(
      rt, name, jsi::Function::createFromHostFunction(rt, jsi::PropNameID::forAscii(rt, name), argc, std::move(body)));
}

} // namespace

bool installThemeEngine(jsi::Runtime &rt) {
  auto binding = UIManagerBinding::getBinding(rt);
  if (binding == nullptr) {
    return false;
  }
  auto &uiManager = binding->getUIManager();
  if (engine == nullptr) {
    engine = std::make_shared<Engine>(uiManager);
    uiManager.registerCommitHook(*engine);
  }

  jsi::Object api(rt);

  // bind(node, [prop, slot, prop, slot, …], stale)
  defineFunction(rt, api, "bind", 3, [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t) {
    auto node = nodeFrom(rt, args[0]);
    auto pairs = args[1].asObject(rt).asArray(rt);
    std::vector<Binding> bindings;
    size_t length = pairs.size(rt);
    bindings.reserve(length / 2);
    for (size_t i = 0; i + 1 < length; i += 2) {
      auto prop = static_cast<int>(pairs.getValueAtIndex(rt, i).asNumber());
      auto slot = static_cast<int64_t>(pairs.getValueAtIndex(rt, i + 1).asNumber());
      if (prop < 0 || prop >= static_cast<int>(Prop::Count) || slot < 0) {
        continue;
      }
      bindings.push_back(Binding{static_cast<Prop>(prop), static_cast<uint32_t>(slot)});
    }
    engine->bind(node->getFamilyShared(), bindings, args[2].getBool());
    return jsi::Value::undefined();
  });

  // unbind(node, [prop, …])
  defineFunction(rt, api, "unbind", 2, [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t) {
    auto node = nodeFrom(rt, args[0]);
    auto ids = args[1].asObject(rt).asArray(rt);
    std::vector<Prop> props;
    size_t length = ids.size(rt);
    for (size_t i = 0; i < length; i++) {
      auto prop = static_cast<int>(ids.getValueAtIndex(rt, i).asNumber());
      if (prop >= 0 && prop < static_cast<int>(Prop::Count)) {
        props.push_back(static_cast<Prop>(prop));
      }
    }
    engine->unbind(&node->getFamily(), props);
    return jsi::Value::undefined();
  });

  // setSlots([slot, colour, …], changed) — colour: ARGB as processColor gives,
  // null for none, undefined to forget the slot.
  defineFunction(rt, api, "setSlots", 2, [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *args, size_t) {
    auto pairs = args[0].asObject(rt).asArray(rt);
    bool changed = args[1].getBool();
    size_t length = pairs.size(rt);
    for (size_t i = 0; i + 1 < length; i += 2) {
      auto slot = static_cast<int64_t>(pairs.getValueAtIndex(rt, i).asNumber());
      if (slot < 0) {
        continue;
      }
      engine->setSlot(static_cast<uint32_t>(slot), colourFrom(pairs.getValueAtIndex(rt, i + 1)), changed);
    }
    return jsi::Value::undefined();
  });

  defineFunction(rt, api, "apply", 0, [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) {
    auto start = std::chrono::steady_clock::now();
    auto counters = engine->apply();
    auto ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - start).count();
    return countersToJs(rt, counters, ms);
  });

  // The commit hook's work since launch, and how many views are bound.
  defineFunction(rt, api, "stats", 0, [](jsi::Runtime &rt, const jsi::Value &, const jsi::Value *, size_t) {
    auto result = countersToJs(rt, engine->hookCounters(), 0);
    result.asObject(rt).setProperty(rt, "bound", static_cast<double>(engine->size()));
    return result;
  });

  rt.global().setProperty(rt, "__xyneThemeEngine", std::move(api));
  return true;
}

} // namespace xyne
