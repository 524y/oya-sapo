plugins {
    alias(libs.plugins.android.application)
}

// 端末にはインストールしない。試験スクリプトが、作成した APK を app_process に渡して実行する。
android {
    // Java だけを使用するため、Kotlin の標準ライブラリを含めない。
    enableKotlin = false
    namespace = "app.oyasapo.uidump"
    compileSdk {
        version = release(37) { minorApiLevel = 2 }
    }

    defaultConfig {
        minSdk = 29
        targetSdk = 36
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        // インストールするアプリではないため、アイコンなどを確認しない。
        checkOnly += "NewApi"
    }
}
