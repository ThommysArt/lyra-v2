const {
	withGradleProperties,
	withAppBuildGradle,
	withDangerousMod,
	withProjectBuildGradle,
	withMainApplication,
} = require("expo/config-plugins");
const fs = require("node:fs");
const path = require("node:path");
module.exports = function withLyra(config) {
	config = withGradleProperties(config, (c) => {
		const values = {
			"android.targetSdkVersion": "37",
			"android.compileSdkVersion": "37",
			"android.minSdkVersion": "29",
			"android.enableMinifyInReleaseBuilds": "false",
			reactNativeArchitectures: "arm64-v8a,x86_64",
			"org.gradle.workers.max": "2",
		};
		c.modResults = c.modResults.filter(
			(p) => !(p.type === "property" && p.key in values),
		);
		for (const [key, value] of Object.entries(values))
			c.modResults.push({ type: "property", key, value });
		return c;
	});
	config = withProjectBuildGradle(config, (c) => {
		const block = `
// lyra-sdk-platform: explicit SDK package override for major.minor platforms.
subprojects { project ->
  project.plugins.withId('com.android.base') {
    def sdkTarget = System.getenv('LYRA_ANDROID_SDK_TARGET')
    if (sdkTarget) project.androidComponents.finalizeDsl { dsl -> dsl.compileSdkVersion(sdkTarget) }
  }
}
`;
		if (!c.modResults.contents.includes("lyra-sdk-platform"))
			c.modResults.contents = c.modResults.contents.replace(
				'apply plugin: "expo-root-project"',
				block + '\napply plugin: "expo-root-project"',
			);
		return c;
	});
	config = withAppBuildGradle(config, (c) => {
		const label = config.extra?.lyraRelease?.label;
		if (label && /^(dev|preview|prod)\d+\.\d+\.\d+$/.test(label)) {
			c.modResults.contents = c.modResults.contents
				.replace(/versionName "[^"]*"/, `versionName "${label}"`)
				.replace(
					/versionCode \d+/,
					`versionCode ${config.android?.versionCode || 1}`,
				);
		}
		if (!c.modResults.contents.includes("lyra-instrumentation"))
			c.modResults.contents += `\n// lyra-instrumentation\nandroid { testBuildType 'release'; defaultConfig { testInstrumentationRunner 'androidx.test.runner.AndroidJUnitRunner' } }\ndependencies { androidTestImplementation 'androidx.test:runner:1.6.2'; androidTestImplementation 'androidx.test:rules:1.6.1'; androidTestImplementation 'androidx.test.ext:junit:1.2.1' }\n`;
		return c;
	});
	config = withMainApplication(config, (c) => {
		const line =
			"    com.oney.WebRTCModule.WebRTCModuleOptions.getInstance().enableMediaProjectionService = true";
		if (!c.modResults.contents.includes("enableMediaProjectionService"))
			c.modResults.contents = c.modResults.contents.replace(
				"    super.onCreate()",
				"    super.onCreate()\n" + line,
			);
		return c;
	});
	config = withDangerousMod(config, [
		"android",
		(c) => {
			const proguard = path.join(
				c.modRequest.platformProjectRoot,
				"app/proguard-rules.pro",
			);
			const keep =
				"\n-keep class expo.modules.lyraengine.NativeBridge { *; }\n";
			if (
				!fs
					.readFileSync(proguard, "utf8")
					.includes("expo.modules.lyraengine.NativeBridge")
			)
				fs.appendFileSync(proguard, keep);
			const licenses = path.join(
				c.modRequest.platformProjectRoot,
				"app/src/main/assets/lyra-licenses",
			);
			const repo = path.resolve(c.modRequest.projectRoot, "../..");
			const fontPackage = path.dirname(
				require.resolve("@expo-google-fonts/dm-sans/package.json"),
			);
			const fonts = path.join(c.modRequest.platformProjectRoot, "app/src/main/res/font");
			fs.mkdirSync(fonts, { recursive: true });
			fs.copyFileSync(
				path.join(fontPackage, "400Regular/DMSans_400Regular.ttf"),
				path.join(fonts, "lyra_dm_sans.ttf"),
			);
			fs.mkdirSync(licenses, { recursive: true });
			for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY.md"]) {
				fs.copyFileSync(path.join(repo, file), path.join(licenses, file));
			}
			fs.copyFileSync(
				path.join(fontPackage, "LICENSE_FONT"),
				path.join(licenses, "DM-Sans-OFL.txt"),
			);
			const destination = path.join(
				c.modRequest.platformProjectRoot,
				"app/src/androidTest/java/app/lyra/share",
			);
			fs.mkdirSync(destination, { recursive: true });
			for (const file of fs.readdirSync(
				path.join(c.modRequest.projectRoot, "tests/android"),
			)) {
				if (file.endsWith(".kt"))
					fs.copyFileSync(
						path.join(c.modRequest.projectRoot, "tests/android", file),
						path.join(destination, file),
					);
			}
			return c;
		},
	]);
	return config;
};
