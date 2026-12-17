/**
 * ESLint rule (type-aware): an UnreadableString is never turned into text.
 *
 * At run time each of these throws (UnreadableStringMisuse); this rule reports them at compile
 * time instead, wherever the type shows an UnreadableString:
 * - a template literal expression, tagged ones too (`${box}`, Prisma.sql`${box}`);
 * - `+` / `+=` with a box on either side;
 * - `String(box)`;
 * - a "sink" call with a box anywhere inside an argument (nested objects and arrays too):
 *   JSON.stringify, and by default `*.json(...)` (res.json), `*.send(...)`, `axios.*(...)`.
 *
 * (`box.toString()` is already a TypeScript error: toString is declared with `this: never`.)
 * Values typed `any` are invisible here; the run-time throw covers them.
 *
 * Options: [{ sinks?: string[], allowedFiles?: string[] }]
 * - sinks: callee patterns: an exact callee ("JSON.stringify"), "*.name" (any object), or
 *   "obj.*" (any method of obj). Replaces the default list.
 * - allowedFiles: path suffixes of files allowed to pass a box to a sink (where the value has
 *   been opened at run time but its type still says UnreadableString).
 */

const DEFAULT_SINKS = ['JSON.stringify', '*.json', '*.send', 'axios.*'];
const TYPE_NAME = 'UnreadableString';
const MAX_DEPTH = 4;
const MAX_PROPERTIES = 300;

function calleeText(callee) {
  if (callee.type === 'Identifier') return callee.name;
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
    const object = callee.object.type === 'Identifier' ? callee.object.name : '…';
    return `${object}.${callee.property.name}`;
  }
  return null;
}

function matchesSink(text, sinks) {
  if (!text) return false;
  const [object, method] = text.includes('.') ? text.split('.') : [null, text];
  return sinks.some((sink) => {
    if (sink === text) return true;
    if (sink.startsWith('*.')) return method === sink.slice(2) && object !== null;
    if (sink.endsWith('.*')) return object === sink.slice(0, -2);
    return false;
  });
}

module.exports = {
  meta: {
    type: 'problem',
    docs: {
      description: 'An UnreadableString is never turned into text (template, +, String(), JSON / response / HTTP bodies)',
    },
    schema: [
      {
        type: 'object',
        properties: {
          sinks: { type: 'array', items: { type: 'string' } },
          allowedFiles: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      template:
        'An UnreadableString in a template literal throws at run time. Decide on facts, or build the text with compose.',
      plus: 'An UnreadableString in `+` throws at run time. Decide on facts, or build the text with compose.',
      string: 'String(UnreadableString) throws at run time. Decide on facts, or build the text with compose.',
      sink:
        '{{callee}}(...) would serialize an UnreadableString{{path}}, which throws at run time. ' +
        'Send facts, or a contract field marked unreadableString(); to log it, use the logger (it redacts).',
    },
  },

  create(context) {
    const services = context.sourceCode?.parserServices ?? context.parserServices;
    if (!services?.program || !services.esTreeNodeToTSNodeMap) return {};
    const checker = services.program.getTypeChecker();
    const ts = require('typescript');
    const options = context.options[0] ?? {};
    const sinks = options.sinks ?? DEFAULT_SINKS;
    const filename = context.filename ?? context.getFilename();
    const sinkAllowed = (options.allowedFiles ?? []).some((suffix) => filename.endsWith(suffix));

    const typeOf = (node) => checker.getTypeAtLocation(services.esTreeNodeToTSNodeMap.get(node));

    const isBox = (type) => {
      const symbol = type.aliasSymbol ?? type.getSymbol();
      return !!symbol && symbol.getName() === TYPE_NAME;
    };

    /** The type itself, or one member of its union / intersection, is an UnreadableString. */
    const isOrHasBox = (type) => {
      if (type.flags & ts.TypeFlags.Any) return false;
      if (type.isUnionOrIntersection()) return type.types.some(isOrHasBox);
      return isBox(type);
    };

    /** Where inside `type` an UnreadableString sits (" at .a.b"), or null. */
    const boxPath = (type, node, depth, seen) => {
      if (type.flags & ts.TypeFlags.Any) return null;
      if (type.isUnionOrIntersection()) {
        for (const part of type.types) {
          const found = boxPath(part, node, depth, seen);
          if (found !== null) return found;
        }
        return null;
      }
      if (isBox(type)) return '';
      if (depth >= MAX_DEPTH || !(type.flags & ts.TypeFlags.Object) || seen.has(type)) return null;
      if (type.getCallSignatures().length > 0) return null;
      seen.add(type);
      if (checker.isArrayType(type) || checker.isTupleType(type)) {
        for (const element of checker.getTypeArguments(type)) {
          const found = boxPath(element, node, depth + 1, seen);
          if (found !== null) return `[]${found}`;
        }
        return null;
      }
      const properties = checker.getPropertiesOfType(type);
      if (properties.length > MAX_PROPERTIES) return null;
      for (const property of properties) {
        const found = boxPath(checker.getTypeOfSymbolAtLocation(property, node), node, depth + 1, seen);
        if (found !== null) return `.${property.getName()}${found}`;
      }
      return null;
    };

    const checkTemplate = (template) => {
      // unreadableText`...${box}...` keeps the parts apart (services/encryption/egress.ts): not text.
      const parent = template.parent;
      if (parent && parent.type === 'TaggedTemplateExpression' && parent.quasi === template) {
        const tag = parent.tag;
        const tagName = tag.type === 'Identifier' ? tag.name : tag.type === 'MemberExpression' && !tag.computed ? tag.property.name : null;
        if (tagName === 'unreadableText') return;
      }
      for (const expression of template.expressions) {
        if (isOrHasBox(typeOf(expression))) context.report({ node: expression, messageId: 'template' });
      }
    };

    return {
      TemplateLiteral: checkTemplate,

      BinaryExpression(node) {
        if (node.operator !== '+') return;
        if (isOrHasBox(typeOf(node.left)) || isOrHasBox(typeOf(node.right))) context.report({ node, messageId: 'plus' });
      },

      AssignmentExpression(node) {
        if (node.operator !== '+=') return;
        if (isOrHasBox(typeOf(node.left)) || isOrHasBox(typeOf(node.right))) context.report({ node, messageId: 'plus' });
      },

      CallExpression(node) {
        const callee = calleeText(node.callee);
        if (callee === 'String') {
          if (node.arguments[0] && isOrHasBox(typeOf(node.arguments[0]))) context.report({ node, messageId: 'string' });
          return;
        }
        if (sinkAllowed || !matchesSink(callee, sinks)) return;
        for (const argument of node.arguments) {
          const tsNode = services.esTreeNodeToTSNodeMap.get(argument);
          const path = boxPath(checker.getTypeAtLocation(tsNode), tsNode, 0, new Set());
          if (path !== null) {
            context.report({ node: argument, messageId: 'sink', data: { callee, path: path ? ` (at ${path.replace(/^\./, '')})` : '' } });
            return;
          }
        }
      },
    };
  },
};
