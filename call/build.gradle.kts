import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.kotlin.jvm)
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

kotlin {
    compilerOptions { jvmTarget = JvmTarget.JVM_17 }
}

/** 結合テスト(e2e/)で、親の端末の代わりに実行するプログラム */
val e2e = sourceSets.create("e2e") {
    compileClasspath += sourceSets.main.get().output
    runtimeClasspath += sourceSets.main.get().output
}
configurations[e2e.implementationConfigurationName].extendsFrom(configurations.implementation.get(), configurations.api.get())
configurations[e2e.runtimeOnlyConfigurationName].extendsFrom(configurations.runtimeOnly.get())

/** webrtc-java が配布するネイティブライブラリの名前(例: linux-x86_64) */
fun nativePlatform(): String {
    val os = System.getProperty("os.name").lowercase()
    val arch = when (val name = System.getProperty("os.arch")) {
        "amd64", "x86_64" -> "x86_64"
        "arm64", "aarch64" -> "aarch64"
        else -> name
    }
    return when {
        "mac" in os -> "macos-$arch"
        "windows" in os -> "windows-$arch"
        else -> "linux-$arch"
    }
}

dependencies {
    api(libs.okhttp)
    implementation(libs.serialization.json)

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testRuntimeOnly(libs.junit.launcher)

    "e2eImplementation"(libs.webrtc.java)
    "e2eRuntimeOnly"(variantOf(libs.webrtc.java) { classifier(nativePlatform()) })
}

tasks.test {
    useJUnitPlatform()
    // TypeScript と共通のテストデータ
    val testdata = rootProject.file("protocol/testdata/messages.json")
    inputs.file(testdata).withPropertyName("testdata").withPathSensitivity(PathSensitivity.NONE)
    systemProperty("oyasapo.testdata", testdata.path)
}

val e2eJar = tasks.register<Jar>("e2eJar") {
    archiveClassifier = "e2e"
    from(e2e.output)
}

/** 結合テストから java コマンドで起動できるように、実行に必要な jar を1つのディレクトリに集める。 */
tasks.register<Sync>("installE2e") {
    from(e2eJar, tasks.jar, configurations[e2e.runtimeClasspathConfigurationName])
    into(layout.buildDirectory.dir("e2e/lib"))
}
