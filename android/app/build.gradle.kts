plugins {
    id("com.android.application")
}

android {
    namespace = "com.v1pach.jcode"
    compileSdk = 37

    defaultConfig {
        applicationId = "com.v1pach.jcode"
        minSdk = 26
        targetSdk = 37
        versionCode = 7
        versionName = "0.7"
        // -PjcodeAbi=x86_64 builds for an emulator; the sherpa libraries for it must be put into jniLibs by hand
        ndk { abiFilters += listOf(project.findProperty("jcodeAbi")?.toString() ?: "arm64-v8a") }
    }
    signingConfigs {
        // sideloaded personal tool: the same debug key as the author's other apps, named explicitly because
        // the build otherwise picks ~/.config/.android on some shells and updates stop installing
        getByName("debug") { storeFile = file(System.getProperty("user.home") + "/.android/debug.keystore") }
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    buildFeatures { buildConfig = true }
    packaging { jniLibs.useLegacyPackaging = true } // compressed libraries: a smaller APK to pass around
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_11
        targetCompatibility = JavaVersion.VERSION_11
    }
}

dependencies {
    implementation("com.alphacephei:vosk-android:0.3.75")
    implementation("org.apache.commons:commons-compress:1.27.1")
}
