plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

// The onboarding landscape is the extension's own file, copied into generated resources at build
// time and never committed. There is no fallback image: a missing source fails the build.
val onboardingLandscape: File = rootDir.resolve("../../apps/extension/public/brand/onboarding-landscape.webp")
// The core's extension-parity fixture (CoreBridgeTest) and the coordination UI fixture the Rust
// suite writes and verifies (NostrMultisigFlowTest), and the extension's multisig proposal
// (MultisigTransactionsTest), copied into the instrumented-test assets.
val parityFixture: File = rootDir.resolve("../core/tests/fixtures/extension-parity.json")
val coordinationFixture: File = rootDir.resolve("../core/tests/fixtures/ui-coordination.json")
// The in-app browser's document-start script (bun run mobile:assets), copied into the app's assets.
val providerScript: File = rootDir.resolve("../web/bramble-provider.generated.js")
val multisigFixture: File = rootDir.resolve("../core/tests/fixtures/extension-multisig-transactions.json")
// The Speculos transcripts the Ledger Bluetooth driver replays (ledger/LedgerBleDriverTest).
val ledgerFixture: File = rootDir.resolve("../core/tests/fixtures/extension-ledger.jsonl")
// The extension's recorded recovery reviews (RecoveryFlowTest).
val recoveryFixture: File = rootDir.resolve("../core/tests/fixtures/extension-account-recovery.jsonl")
// "Find by address" (OwnAccountsCoreTest): the extension's address-import capture.
val addressImportFixture: File = rootDir.resolve("../core/tests/fixtures/extension-address-import.jsonl")
// Argent Multisig 0.2's CASM as Argent publishes it (sha256 ca265846…), cut to the three fields the
// core hashes against the pin; FixtureNode answers starknet_getCompiledCasm with it.
val multisigCasm: File = rootDir.resolve("../core/tests/fixtures/argent-multisig-0.2.0.casm")
val brambleRes = layout.buildDirectory.dir("generated/bramble-res")
val brambleAssets = layout.buildDirectory.dir("generated/bramble-assets")
val brambleTestAssets = layout.buildDirectory.dir("generated/bramble-test-assets")

val copyOnboardingLandscape by tasks.registering(Copy::class) {
    check(onboardingLandscape.isFile) { "missing $onboardingLandscape (the extension's onboarding landscape)" }
    from(onboardingLandscape)
    into(brambleRes.map { it.dir("drawable-nodpi") })
    rename { "onboarding_landscape.webp" }
}

val copyProviderScript by tasks.registering(Copy::class) {
    check(providerScript.isFile) { "missing $providerScript (run bun run mobile:assets)" }
    from(providerScript)
    into(brambleAssets)
}

val copyParityFixture by tasks.registering(Copy::class) {
    check(parityFixture.isFile) { "missing $parityFixture (run bun run mobile:parity)" }
    check(coordinationFixture.isFile) { "missing $coordinationFixture" }
    check(multisigFixture.isFile) { "missing $multisigFixture" }
    check(ledgerFixture.isFile) { "missing $ledgerFixture" }
    check(recoveryFixture.isFile) { "missing $recoveryFixture" }
    check(addressImportFixture.isFile) { "missing $addressImportFixture" }
    check(multisigCasm.isFile) { "missing $multisigCasm" }
    from(
        parityFixture,
        coordinationFixture,
        multisigFixture,
        ledgerFixture,
        recoveryFixture,
        addressImportFixture,
        multisigCasm,
    )
    into(brambleTestAssets)
}

// The Rust core (the .so files and their Kotlin bindings) comes from mobile/scripts/build-core-android.sh.
// This task runs that script before every build, so a clean checkout or "Clean Project" builds from
// the IDE. Gradle skips it when the core sources, the lockfile, the script, the profile and the ABIs
// have not changed. CI builds and caches the core in its own step and passes -Pbramble.prebuiltCore=true.
val coreDir: File = rootDir.resolve("../core")
val coreScript: File = rootDir.resolve("../scripts/build-core-android.sh")
// A release build when Gradle was asked for a release task, else debug (also for IDE sync).
val coreProfile = if (gradle.startParameter.taskNames.any { it.contains("Release") }) "release" else "debug"
// The script's default ABIs unless BRAMBLE_ANDROID_ABIS (or -Pbramble.coreAbis) narrows them.
val coreAbis =
    providers
        .gradleProperty("bramble.coreAbis")
        .orElse(providers.environmentVariable("BRAMBLE_ANDROID_ABIS"))
        .orElse("arm64-v8a x86_64")

val buildCore by tasks.registering(Exec::class) {
    description = "Builds the Rust core and its Kotlin bindings (mobile/scripts/build-core-android.sh)."
    onlyIf("the core is not prebuilt") {
        !providers.gradleProperty("bramble.prebuiltCore").isPresent
    }

    inputs.files(
        fileTree(coreDir.resolve("src")),
        coreDir.resolve("Cargo.toml"),
        coreDir.resolve("Cargo.lock"),
    )
    inputs.file(coreScript)
    inputs.property("profile", coreProfile)
    inputs.property("abis", coreAbis)

    outputs.dir("src/main/jniLibs")
    outputs.dir(layout.buildDirectory.dir("generated/uniffi"))

    commandLine("bash", coreScript.path, coreProfile)

    doFirst {
        // Setup shell path for cases when the IDE is launched from dock.
        // Sets environment for:
        // - NDK directory (ANDROID_NDK_HOME when set, else the newest NDK installed in the SDK)
        // - Android ABIs to be built
        // - Cargo path
        val ndkRoot =
            androidComponents.sdkComponents.sdkDirectory
                .get()
                .dir("ndk")
                .asFile
        // The version comes from each NDK's source.properties (Pkg.Revision), not its folder name: a
        // folder reads "30.0.14904198" while its revision is "30.0.14904198-beta1". Only stable
        // "major.minor.build" revisions count, compared as numbers.
        val stableRevision = Regex("""^Pkg\.Revision\s*=\s*(\d+)\.(\d+)\.(\d+)\s*$""", RegexOption.MULTILINE)
        val newestStable =
            ndkRoot
                .listFiles { file -> file.isDirectory }
                .orEmpty()
                .mapNotNull { dir ->
                    dir
                        .resolve("source.properties")
                        .takeIf { it.isFile }
                        ?.let { stableRevision.find(it.readText()) }
                        ?.let { match -> dir to match.groupValues.drop(1).map(String::toLong) }
                }.maxWithOrNull { (_, a), (_, b) ->
                    a.zip(b).map { (x, y) -> x.compareTo(y) }.firstOrNull { it != 0 } ?: 0
                }?.first
        val ndk = System.getenv("ANDROID_NDK_HOME")?.takeIf { it.isNotBlank() }?.let(::File) ?: newestStable
        checkNotNull(ndk) {
            "no stable NDK: set ANDROID_NDK_HOME or install one with the SDK manager (looked in $ndkRoot)"
        }
        check(ndk.isDirectory) { "missing NDK $ndk (from ANDROID_NDK_HOME)" }
        logger.info("buildCore: NDK $ndk")
        environment("ANDROID_NDK_HOME", ndk.path)
        environment("BRAMBLE_ANDROID_ABIS", coreAbis.get())
        environment("PATH", "${System.getProperty("user.home")}/.cargo/bin:${System.getenv("PATH")}")
    }
}

android {
    namespace = "org.bramble.wallet"
    compileSdk = 37

    defaultConfig {
        applicationId = "org.bramble.wallet"
        minSdk = 28
        targetSdk = 37
        versionCode = 1
        versionName = "0.1.0"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        // With the orchestrator, every test starts in a fresh process with no vault and default
        // preferences (network mainnet, theme dark): the equivalent of iOS "uninstall first".
        testInstrumentationRunnerArguments["clearPackageData"] = "true"
        // Host environment variables never reach the device, so CI is forwarded explicitly: the
        // opt-in live mainnet test refuses to run when this is "true".
        testInstrumentationRunnerArguments["ci"] =
            if (System.getenv("CI").isNullOrBlank() || System.getenv("CI") == "false") "false" else "true"
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    // Paths, not Providers: AGP 9 refuses Providers here. preBuild runs the copy tasks first.
    sourceSets["main"].kotlin.directories += "build/generated/uniffi"
    sourceSets["main"].res.directories += brambleRes.get().asFile.path
    sourceSets["main"].assets.directories += brambleAssets.get().asFile.path
    sourceSets["androidTest"].assets.directories += brambleTestAssets.get().asFile.path

    testOptions {
        execution = "ANDROIDX_TEST_ORCHESTRATOR"
        animationsDisabled = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    // BuildConfig.DEBUG gates the test-only transport hooks (WalletStore.rpc and friends).
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

tasks.named("preBuild") { dependsOn(buildCore, copyOnboardingLandscape, copyProviderScript, copyParityFixture) }

dependencies {
    // UniFFI's Kotlin runtime calls the Rust core through JNA.
    implementation("net.java.dev.jna:jna:5.19.1@aar")
    // The oldest Compose, activity and lifecycle lines Navigation 3 below accepts: its
    // navigationevent-compose 1.1.1 needs Compose 1.11 (BOM 2026.04.01), navigation3-ui needs
    // activity-compose 1.12, and lifecycle-viewmodel-navigation3 pins lifecycle 2.11.1.
    implementation(platform("androidx.compose:compose-bom:2026.04.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("androidx.activity:activity-compose:1.12.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.11.1")
    implementation("androidx.lifecycle:lifecycle-process:2.11.1")
    // Navigation 3 (#1251): the app owns its back stack as a list in a ViewModel and NavDisplay
    // renders it. No kotlinx.serialization plugin: no route key is ever serialized.
    implementation("androidx.navigation3:navigation3-runtime:1.2.2")
    implementation("androidx.navigation3:navigation3-ui:1.2.2")
    // Scopes a ViewModel to each back-stack entry and clears it when the entry is popped.
    implementation("androidx.lifecycle:lifecycle-viewmodel-navigation3:2.11.1")
    // The in-app browser's bridge (P16): `addWebMessageListener`, which reports each message's
    // origin and frame, and `addDocumentStartJavaScript`. The platform WebView has neither.
    implementation("androidx.webkit:webkit:1.12.1")

    // JVM unit tests (pure Kotlin: QR, input rules, error text, source hygiene).
    testImplementation("junit:junit:4.13.2")

    // Instrumented tests. Compose finders for Compose UI; Espresso for the secret fields, which
    // are platform EditTexts inside AndroidView and so not Compose semantics nodes; the runner,
    // JUnit rules and ActivityScenario; the orchestrator for a clean process per test.
    androidTestImplementation(platform("androidx.compose:compose-bom:2026.04.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.7.0")
    androidTestUtil("androidx.test:orchestrator:1.5.1")

    // Nostr relay WebSockets for multisig coordination: API 28 has no platform WebSocket client.
    // Pinned exactly; used by coordination/CoordinationStore.kt (mobile/docs/nostr-multisig.md §10).
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
