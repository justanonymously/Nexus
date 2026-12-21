import java.io.FileInputStream
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.nexus.assistant"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.nexus.assistant"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        ndk {
            // Evaluate ABIs: litertlm-android:0.21.0 ships arm64-v8a & x86_64 only; OPPO Reno 16C 5G is arm64-v8a.
            abiFilters += listOf("arm64-v8a")
        }
    }

    signingConfigs {
        create("release") {
            val keystoreFile = rootProject.file("keystore.properties")
            val envStore = System.getenv("NEXUS_KEYSTORE_PATH")
            if (keystoreFile.exists()) {
                val props = Properties()
                FileInputStream(keystoreFile).use { props.load(it) }
                storeFile = rootProject.file(props.getProperty("storeFile", "nexus-release.jks"))
                storePassword = props.getProperty("storePassword", "")
                keyAlias = props.getProperty("keyAlias", "nexus")
                keyPassword = props.getProperty("keyPassword", "")
            } else if (!envStore.isNullOrBlank()) {
                val candidate = file(envStore)
                if (candidate.exists()) {
                    storeFile = candidate
                    storePassword = System.getenv("NEXUS_KEYSTORE_PASSWORD") ?: ""
                    keyAlias = System.getenv("NEXUS_KEY_ALIAS") ?: "nexus"
                    keyPassword = System.getenv("NEXUS_KEY_PASSWORD") ?: ""
                }
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            val relSigning = signingConfigs.getByName("release")
            signingConfig = if (relSigning.storeFile != null && relSigning.storeFile!!.exists()) {
                relSigning
            } else {
                signingConfigs.getByName("debug")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.lifecycle:lifecycle-process:2.8.6")
    implementation("com.google.ai.edge.litertlm:litertlm-android:0.21.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
