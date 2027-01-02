plugins {
    id("com.android.application")
    id("com.chaquo.python")
}

android {
    namespace = "com.vrishteacreates.velocityrush"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.vrishteacreates.velocityrush"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"

        ndk {
            // Python 3.12+ on Android is 64-bit only. arm64-v8a covers real phones,
            // x86_64 covers the Android emulator.
            abiFilters += listOf("arm64-v8a", "x86_64")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            isShrinkResources = false
            // Signed with the standard Android debug key so anyone can rebuild and
            // install the APK without a private keystore. Swap in your own release
            // signing config before publishing to Google Play.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    sourceSets {
        getByName("main") {
            // The web game is packaged verbatim as Android assets. MainActivity copies
            // them into filesDir/web/game before the embedded Python server starts.
            assets.directories.add("../../frontend/game")
        }
    }

    packaging {
        resources {
            excludes += setOf("META-INF/*.kotlin_module")
        }
    }
}

chaquopy {
    defaultConfig {
        version = "3.12"
        // buildPython is auto-detected (`py -3.12` on Windows). If Python 3.12 is not
        // registered with the py launcher, add buildPython("/path/to/python3.12").
    }
    sourceSets {
        getByName("main") {
            // A single root containing all Python packages (staged by syncPythonSources).
            // Chaquopy merges source roots flat, so each package must keep its directory.
            srcDir(layout.buildDirectory.dir("generated/vrPython").get().asFile.absolutePath)
        }
    }
}

// Stage mobile_server.py plus the shared engine/database/multiplayer packages into one
// Python source root. The repository root stays the single source of truth.
val syncPythonSources = tasks.register<Sync>("syncPythonSources") {
    group = "chaquopy"
    description = "Stages Velocity Rush Python sources for Chaquopy"
    into(layout.buildDirectory.dir("generated/vrPython"))
    // mobile_server.py already lives in src/main/python (Chaquopy's default source set).
    from("../../backend") {
        include("__init__.py", "config.py")
        into("backend")
    }
    from("../../database") {
        include("*.py")
        into("database")
    }
    from("../../game_engine") {
        include("*.py")
        into("game_engine")
    }
    from("../../multiplayer") {
        include("*.py")
        into("multiplayer")
    }
}

tasks.configureEach {
    if (name.startsWith("merge") && name.endsWith("PythonSources")) {
        dependsOn(syncPythonSources)
    }
}
