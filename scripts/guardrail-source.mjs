import { parse, resolve } from "node:path";

import ts from "typescript";

// Bind local aliases without loading dependencies or type-checking the workspace.
export function inspectSources(root, files) {
  const product = files.filter(({ rel }) => !rel.startsWith("scripts/"));
  const paths = product.map(({ rel }) => resolve(root, rel));
  const program = ts.createProgram(paths, {
    allowJs: true,
    noLib: true,
    noResolve: true,
    types: [],
  });
  const checker = program.getTypeChecker();
  return product.map(({ rel }, index) =>
    inspect(program.getSourceFile(paths[index]), checker, rel),
  );
}

function inspect(source, checker, rel) {
  const imports = [];
  let timers = 0;
  let effects = 0;
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) imports.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      imports.push(node.argument.literal.text);
    } else if (ts.isExternalModuleReference(node)) {
      imports.push(node.expression.text);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const [arg] = node.arguments;
      if (
        callee.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(callee) && callee.text === "require")
      ) {
        if (arg && ts.isStringLiteralLike(arg)) imports.push(arg.text);
      } else {
        const { name, module } = resolveCall(callee, checker);
        if (name === "useEffect" || name === "useLayoutEffect") effects++;
        if (name === "setTimeout" || name === "setInterval" || name === "sleep") {
          if (!isMockLatency(rel, module, node.arguments[2])) timers++;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return { rel, imports, timers, effects };
}

function resolveCall(expression, checker) {
  const seen = new Set();
  while (ts.isIdentifier(expression)) {
    const declaration = checker.getSymbolAtLocation(expression)?.declarations?.[0];
    if (!declaration || seen.has(declaration)) break;
    seen.add(declaration);
    if (
      ts.isImportClause(declaration) &&
      parse(declaration.parent.moduleSpecifier.text).name === "sleep"
    ) {
      return { name: "sleep" };
    }
    if (ts.isImportSpecifier(declaration)) {
      const owner = ts.findAncestor(declaration, ts.isImportDeclaration);
      return {
        name: (declaration.propertyName ?? declaration.name).text,
        module: owner.moduleSpecifier.text,
      };
    }
    if (!ts.isVariableDeclaration(declaration) || !declaration.initializer) break;
    expression = declaration.initializer;
  }
  return {
    name: ts.isPropertyAccessExpression(expression)
      ? expression.name.text
      : expression.text,
  };
}

// The mock server cancels its simulated latency when the request closes.
function isMockLatency(rel, module, options) {
  return (
    rel === "packages/mock/src/endpoints.js" &&
    module === "node:timers/promises" &&
    options &&
    ts.isObjectLiteralExpression(options) &&
    options.properties.some((property) => property.name?.text === "signal")
  );
}
