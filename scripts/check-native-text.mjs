// Regression guard for RN's "Text strings must be rendered within a Text" crash.
import ts from "typescript";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
const failures = [];
const containers = new Set([
	"View",
	"ScrollView",
	"Pressable",
	"Modal",
	"SafeAreaView",
]);
async function scan(folder) {
	for (const entry of await readdir(folder, { withFileTypes: true })) {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) {
			await scan(path);
			continue;
		}
		if (!path.endsWith(".tsx")) continue;
		const file = ts.createSourceFile(
			path,
			await readFile(path, "utf8"),
			ts.ScriptTarget.Latest,
			true,
			ts.ScriptKind.TSX,
		);
		function visit(node) {
			if (
				ts.isJsxElement(node) &&
				containers.has(node.openingElement.tagName.getText(file))
			) {
				for (const child of node.children) {
					const raw = ts.isJsxText(child)
						? child.text.trim().length > 0
						: ts.isJsxExpression(child) &&
							child.expression &&
							(ts.isStringLiteral(child.expression) ||
								ts.isNoSubstitutionTemplateLiteral(child.expression));
					if (raw)
						failures.push(
							`${path}:${file.getLineAndCharacterOfPosition(child.pos).line + 1}: raw text inside ${node.openingElement.tagName.getText(file)}`,
						);
				}
			}
			ts.forEachChild(node, visit);
		}
		visit(file);
	}
}
await scan("apps/native/app");
await scan("apps/native/features");
if (failures.length) throw new Error(failures.join("\n"));
console.log("Native text regression check passed");
