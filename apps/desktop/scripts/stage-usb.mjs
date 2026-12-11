import {createRequire} from "node:module";
import {mkdir,writeFile,copyFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {spawnSync} from "node:child_process";
const require=createRequire(import.meta.url);
const source=dirname(require.resolve("usb/package.json"));
const metadata=require("usb/package.json");
const target=new URL("../engine/",import.meta.url);
await mkdir(target,{recursive:true});
const archive = `node-usb-${metadata.version}-source.tar.gz`;
const result = spawnSync(
  "tar",
  [
    "-C",
    source,
    "--exclude=./node_modules",
    "--exclude=./build",
    "--exclude=./prebuilds",
    "-czf",
    archive,
    ".",
  ],
  { cwd: target, stdio: "inherit" },
);
if(result.status!==0)throw Error("Cannot stage the matching node-usb source");
await copyFile(join(source,"LICENSE"),new URL("node-usb-LICENSE",target));
await copyFile(join(source,"libusb/COPYING"),new URL("libusb-COPYING",target));
await writeFile(new URL("node-usb-NOTICE",target),`node-usb ${metadata.version}\nhttps://github.com/node-usb/node-usb\nMIT wrapper with bundled LGPL libusb. The npm distribution provides N-API prebuilds.\nThe matching wrapper/libusb source, build configuration and licenses are included.\nRebuild from the source archive with npm install and npm run rebuild, using the target platform's development tools.\nElectron packaging retains these N-API binaries without an Electron ABI rebuild. Installed-app verification loads the native binding.\n`);
