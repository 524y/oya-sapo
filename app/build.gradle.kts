import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

/** リポジトリに含めない設定。Gradle のプロパティ、local.properties、環境変数の順に参照する。 */
val localProperties = Properties().apply {
    val file = rootProject.file("local.properties")
    if (file.exists()) file.inputStream().use(::load)
}
fun setting(property: String, environment: String): String? =
    listOf(
        providers.gradleProperty(property).orNull,
        localProperties.getProperty(property),
        providers.environmentVariable(environment).orNull,
    ).firstOrNull { !it.isNullOrBlank() }

val serverUrl = setting("oyasapo.serverUrl", "OYASAPO_SERVER_URL")
val keystoreFile = setting("oyasapo.keystoreFile", "OYASAPO_KEYSTORE_FILE")

android {
    namespace = "app.oyasapo"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        applicationId = "app.oyasapo"
        minSdk = 29
        // 37 にすると、LAN 内の直接通信に ACCESS_LOCAL_NETWORK の許可が必要になる(設計書 第6章)。
        targetSdk = 36
        versionCode = 4
        versionName = "0.2.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = rootProject.file(keystoreFile)
                storePassword = setting("oyasapo.keystorePassword", "OYASAPO_KEYSTORE_PASSWORD")
                keyAlias = setting("oyasapo.keyAlias", "OYASAPO_KEY_ALIAS")
                // PKCS12 形式では、鍵と保管庫のパスワードが同じになる。
                keyPassword = storePassword
            }
        }
    }

    buildTypes {
        debug {
            // エミュレーターから、開発サーバー(npm run dev)に接続する。
            buildConfigField("String", "SERVER_URL", "\"${serverUrl ?: "http://10.0.2.2:8787"}\"")
            ndk { abiFilters += "x86_64" }
        }
        release {
            buildConfigField("String", "SERVER_URL", "\"${serverUrl.orEmpty()}\"")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfig = signingConfigs.findByName("release")
        }
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        warningsAsErrors = true
        // スマートフォン専用のため、ChromeOS 向けの ABI は含めない(設計書 第6章)。
        disable += "ChromeOsAbiSupport"
        // 依存ライブラリと SDK の更新は、ビルドの成否と分けて判断する。
        informational += listOf("GradleDependency", "NewerVersionAvailable", "AndroidGradlePluginVersion", "OldTargetApi")
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
        unitTests.all {
            // Android のフレームワークの取得元にも、Maven Central のミラーを使用する。
            it.systemProperty(
                "robolectric.dependency.repo.url", "https://maven-central.storage-download.googleapis.com/maven2",
            )
        }
    }
}

/** 接続先が決まっていない配布用の APK を作成しない。 */
val checkServerUrl = tasks.register("checkServerUrl") {
    val url = serverUrl
    doLast {
        if (url == null) {
            throw GradleException("配布用のビルドには、サーバーの URL(oyasapo.serverUrl)の指定が必要です。README.md を参照してください。")
        }
        if (!url.startsWith("https://")) {
            throw GradleException("配布用のビルドでは、サーバーの URL(oyasapo.serverUrl)に https:// で始まる URL を指定してください。")
        }
    }
}
tasks.configureEach {
    if (name == "preReleaseBuild") dependsOn(checkServerUrl)
}

dependencies {
    implementation(project(":call"))
    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.core)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.coroutines.android)
    implementation(libs.webrtc.android)

    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)
    testImplementation(libs.junit4)
    testImplementation(libs.robolectric)
    debugImplementation(libs.androidx.compose.ui.test.manifest)
}
