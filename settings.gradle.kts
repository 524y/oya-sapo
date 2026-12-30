pluginManagement {
    repositories {
        google()
        // クラウドの開発環境では Maven Central がアクセス制限(429)を返すことがあるため、ミラーを先に指定する。
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        google()
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
        mavenCentral()
    }
}

rootProject.name = "oya-sapo"
include(":app", ":call", ":device-test:ui-dump")
