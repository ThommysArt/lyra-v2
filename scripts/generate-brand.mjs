import { Resvg } from "@resvg/resvg-js";
import pngToIco from "png-to-ico";
import { readFile, writeFile, mkdir } from "node:fs/promises";
const svg = await readFile("assets/brand/lyra.svg", "utf8");
await mkdir("apps/desktop/resources/icons", { recursive: true });
for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
	const png = new Resvg(svg, { fitTo: { mode: "width", value: size } })
		.render()
		.asPng();
	await writeFile(`apps/desktop/resources/icons/${size}x${size}.png`, png);
	if (size === 1024) await writeFile("apps/native/assets/images/icon.png", png);
	if (size === 32) await writeFile("apps/desktop/resources/tray.png", png);
}
await writeFile(
	"apps/desktop/resources/icon.ico",
	await pngToIco("apps/desktop/resources/icons/256x256.png"),
);
await writeFile("apps/desktop/resources/lyra.svg", svg);
const foreground = svg
	.replace('<rect width="1024" height="1024" fill="#0a0a0a"/>', "")
	.replace(
		'<g fill="none"',
		'<g transform="translate(171 171) scale(.666)" fill="none"',
	);
for (const name of [
	"android-icon-foreground.png",
	"android-icon-monochrome.png",
])
	await writeFile(
		`apps/native/assets/images/${name}`,
		new Resvg(foreground).render().asPng(),
	);
await writeFile(
	"apps/native/assets/images/splash-icon.png",
	new Resvg(foreground, { fitTo: { mode: "width", value: 512 } })
		.render()
		.asPng(),
);
console.log(
	"Generated Lyra launcher, adaptive, splash, tray and Windows icons.",
);

await writeFile(
	"apps/desktop/resources/tray.png",
	new Resvg(
		svg.replace(/<rect width="1024" height="1024" fill="#0a0a0a"\/>/, ""),
		{ fitTo: { mode: "width", value: 32 } },
	)
		.render()
		.asPng(),
);
