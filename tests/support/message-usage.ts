import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import ts from "typescript";

/**
 * Which message keys the source uses (HARNESS-3), read statically from the
 * translators next-intl hands out:
 *
 * - `const t = useTranslations("ns")` / `await getTranslations("ns")` (or
 *   `getTranslations({ namespace: "ns" })`, or no namespace for full keys)
 * - a parameter typed `ReturnType<typeof useTranslations<"ns">>` (directly or
 *   through a type alias in the same file)
 *
 * and then `t("key")`, `t.rich("key")`, `t.markup("key")`, `t.raw("key")`,
 * `t.has("key")`. An argument that is a template literal marks every key under
 * its literal head as used (`t(\`meal.${value}\`)` → `ns.meal.*`); a
 * conditional marks both branches. Any other argument (a variable) cannot be
 * read statically and is reported in `dynamic`, so a test can list it.
 */
export type MessageUsage = {
  /** Full keys (namespace included) used as written. */
  exact: Set<string>;
  /** String prefixes of full keys that are all used (template literal heads, `t.raw` subtrees with a trailing "."). */
  prefixes: Set<string>;
  /** Calls whose key could not be read statically: `file:line ns`. */
  dynamic: string[];
};

const TRANSLATOR_FACTORIES = new Set(["useTranslations", "getTranslations"]);
const TRANSLATOR_METHODS = new Set(["rich", "markup", "raw", "has"]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) return sourceFiles(file);
    if (!/\.(ts|tsx)$/.test(entry) || /\.test\.(ts|tsx)$/.test(entry) || entry.endsWith(".d.ts")) return [];
    return [file];
  });
}

/** `"ns"` from `useTranslations("ns")` / `getTranslations({ namespace: "ns" })`; `""` for no namespace; `undefined` if not a translator. */
function factoryNamespace(expression: ts.Expression | undefined): string | undefined {
  let node = expression;
  while (node && (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node))) node = node.expression;
  if (!node || !ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !TRANSLATOR_FACTORIES.has(node.expression.text)) return undefined;
  const [arg] = node.arguments;
  if (!arg) return "";
  if (ts.isStringLiteralLike(arg)) return arg.text;
  if (ts.isObjectLiteralExpression(arg)) {
    for (const property of arg.properties) {
      if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name) && property.name.text === "namespace" && ts.isStringLiteralLike(property.initializer)) {
        return property.initializer.text;
      }
    }
    return "";
  }
  return undefined;
}

/** The namespace in a `ReturnType<typeof useTranslations<"ns">>` type, following type aliases of `file`. */
function typeNamespace(type: ts.TypeNode | undefined, aliases: Map<string, ts.TypeNode>): string | undefined {
  if (!type) return undefined;
  if (ts.isTypeReferenceNode(type) && ts.isIdentifier(type.typeName)) {
    const alias = aliases.get(type.typeName.text);
    if (alias) return typeNamespace(alias, aliases);
    if (type.typeName.text === "ReturnType" && type.typeArguments?.[0] && ts.isTypeQueryNode(type.typeArguments[0])) {
      const query = type.typeArguments[0];
      if (ts.isIdentifier(query.exprName) && TRANSLATOR_FACTORIES.has(query.exprName.text)) {
        const [arg] = query.typeArguments ?? [];
        if (arg && ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal)) return arg.literal.text;
        return "";
      }
    }
  }
  return undefined;
}

/** The namespace of the translator `name` visible at `node`, by walking up its scopes. */
function resolveTranslator(name: string, node: ts.Node, aliases: Map<string, ts.TypeNode>): string | undefined {
  for (let scope: ts.Node | undefined = node.parent; scope; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      for (const parameter of scope.parameters) {
        if (ts.isIdentifier(parameter.name) && parameter.name.text === name) return typeNamespace(parameter.type, aliases);
        if (ts.isObjectBindingPattern(parameter.name)) {
          for (const element of parameter.name.elements) {
            if (ts.isIdentifier(element.name) && element.name.text === name && parameter.type && ts.isTypeLiteralNode(parameter.type)) {
              const member = parameter.type.members.find((m) => ts.isPropertySignature(m) && ts.isIdentifier(m.name) && m.name.text === name) as ts.PropertySignature | undefined;
              return typeNamespace(member?.type, aliases);
            }
          }
        }
      }
    }
    if (ts.isBlock(scope) || ts.isSourceFile(scope)) {
      for (const statement of scope.statements) {
        if (!ts.isVariableStatement(statement)) continue;
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name) && declaration.name.text === name) {
            return factoryNamespace(declaration.initializer);
          }
        }
      }
    }
  }
  return undefined;
}

function join(namespace: string, key: string): string {
  return namespace ? `${namespace}.${key}` : key;
}

/** Reads every non-test `.ts`/`.tsx` file under `srcDir`. */
export function readMessageUsage(srcDir: string): MessageUsage {
  const usage: MessageUsage = { exact: new Set(), prefixes: new Set(), dynamic: [] };
  for (const file of sourceFiles(srcDir)) {
    const text = readFileSync(file, "utf8");
    if (!/(useTranslations|getTranslations)/.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const aliases = new Map<string, ts.TypeNode>();
    source.forEachChild((node) => {
      if (ts.isTypeAliasDeclaration(node)) aliases.set(node.name.text, node.type);
    });
    const where = (node: ts.Node) => `${path.relative(srcDir, file)}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;

    const markArgument = (namespace: string, arg: ts.Expression, raw: boolean, call: ts.Node): void => {
      if (ts.isParenthesizedExpression(arg)) return markArgument(namespace, arg.expression, raw, call);
      if (ts.isStringLiteralLike(arg)) {
        usage.exact.add(join(namespace, arg.text));
        if (raw) usage.prefixes.add(`${join(namespace, arg.text)}.`);
        return;
      }
      if (ts.isTemplateExpression(arg) && (namespace || arg.head.text)) {
        // `meal.${x}` reaches `ns.meal.*`; `sex_${x}` reaches every `ns.sex_…`; `${x}.cell` the whole namespace.
        usage.prefixes.add(namespace && arg.head.text === "" ? `${namespace}.` : join(namespace, arg.head.text));
        return;
      }
      if (ts.isConditionalExpression(arg)) {
        markArgument(namespace, arg.whenTrue, raw, call);
        markArgument(namespace, arg.whenFalse, raw, call);
        return;
      }
      usage.dynamic.push(`${where(call)} ${namespace || "(root)"}`);
    };

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && node.arguments[0]) {
        let callee = node.expression;
        let method: string | undefined;
        if (ts.isPropertyAccessExpression(callee) && TRANSLATOR_METHODS.has(callee.name.text)) {
          method = callee.name.text;
          callee = callee.expression;
        }
        if (ts.isIdentifier(callee)) {
          const namespace = resolveTranslator(callee.text, node, aliases);
          if (namespace !== undefined) markArgument(namespace, node.arguments[0], method === "raw", node);
        }
      }
      node.forEachChild(visit);
    };
    visit(source);
  }
  return usage;
}

/** The keys (dotted, namespace included) that `usage` does not reach. */
export function unusedKeys(keys: readonly string[], usage: MessageUsage): string[] {
  const prefixes = [...usage.prefixes];
  return keys.filter((key) => !usage.exact.has(key) && !prefixes.some((prefix) => key.startsWith(prefix)));
}
