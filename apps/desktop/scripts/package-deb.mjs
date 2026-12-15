import { cp, mkdir, readFile, rm, writeFile, chmod } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
if (process.platform !== "linux") process.exit(0);
const metadata = JSON.parse(
	await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const release = resolve("release");
const staging = join(release, ".debian");
await rm(staging, { recursive: true, force: true });
try {
	await mkdir(join(staging, "DEBIAN"), { recursive: true });
	await mkdir(join(staging, "opt"), { recursive: true });
	await cp(join(release, "linux-unpacked"), join(staging, "opt/lyra"), {
		recursive: true,
	});
	// dpkg installs the helper as root with its required permissions.
	await chmod(join(staging, "opt/lyra/chrome-sandbox"), 0o4755);
	await writeFile(
		join(staging, "DEBIAN/control"),
		`Package: lyra
Version: ${metadata.version.replace("-", "~")}
Section: net
Priority: optional
Architecture: amd64
Maintainer: Lyra contributors <noreply@localhost>
Depends: python3, libgtk-3-0, libnss3, libxss1, libasound2t64 | libasound2, libgbm1, libatk1.0-0, libatk-bridge2.0-0, libdrm2, libxkbcommon0, libatspi2.0-0
Description: Paired local file transfer and view-only screen sharing
 Lyra connects desktop and Android devices over a local network.
`,
	);
	const applications = join(staging, "usr/share/applications");
	await mkdir(applications, { recursive: true });
	await writeFile(
		join(applications, "lyra.desktop"),
		`[Desktop Entry]
Type=Application
Name=Lyra
Comment=Send files and share screens with your paired devices
Exec=/opt/lyra/lyra %F
Icon=lyra
Terminal=false
Categories=Network;FileTransfer;
StartupWMClass=lyra
`,
	);
	const bin = join(staging, "usr/bin");
	await mkdir(bin, { recursive: true });
	await cp(resolve("../../scripts/lyra-cli"), join(bin, "lyra-cli"));
	await cp(
		resolve("../../scripts/install-nautilus-action.sh"),
		join(staging, "opt/lyra/install-nautilus-action.sh"),
	);
	await writeFile(
		join(applications, "lyra-send.desktop"),
		`[Desktop Entry]
Type=Application
Name=Send with Lyra
NoDisplay=true
Icon=lyra
Exec=/opt/lyra/lyra -- %F
MimeType=application/octet-stream;
Terminal=false
`,
	);
	const icons = join(staging, "usr/share/icons/hicolor/scalable/apps");
	await mkdir(icons, { recursive: true });
	await cp(
		new URL("../resources/lyra.svg", import.meta.url),
		join(icons, "lyra.svg"),
	);
	execFileSync(
		"dpkg-deb",
		[
			"--build",
			"--root-owner-group",
			"-Zgzip",
			"-z6",
			staging,
			join(release, `Lyra-${metadata.lyraRelease.label}-linux-x64.deb`),
		],
		{ stdio: "inherit" },
	);
} finally {
	await rm(staging, { recursive: true, force: true });
}
