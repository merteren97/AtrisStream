import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

fun computeSemVerVersionCode(versionName: String, buildOffset: Int = 0): Int {
    val regex = Regex("""^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$""")
    val match = regex.matchEntire(versionName.trim())
        ?: throw GradleException("Invalid SemVer versionName '$versionName' for versionCode calculation.")
    val major = match.groupValues[1].toInt()
    val minor = match.groupValues[2].toInt()
    val patch = match.groupValues[3].toInt()
    val prerelease = match.groupValues[4]

    if (minor !in 0..99) throw GradleException("SemVer minor ($minor) must be in 0..99")
    if (patch !in 0..99) throw GradleException("SemVer patch ($patch) must be in 0..99")
    if (buildOffset !in 0..99) throw GradleException("buildOffset ($buildOffset) must be in 0..99")

    val channelOffset = if (prerelease.isBlank()) {
        900 + buildOffset
    } else {
        val parts = prerelease.split('.')
        val label = parts.first().lowercase()
        val num = parts.drop(1).firstNotNullOfOrNull { it.toIntOrNull() } ?: 0
        val clamped = num.coerceIn(0, 299)
        when (label) {
            "alpha" -> 0 + clamped
            "beta" -> 300 + clamped
            "rc" -> 600 + clamped
            else -> 0 + clamped
        }
    }

    return major * 10_000_000 + minor * 100_000 + patch * 1_000 + channelOffset
}

val defaultExpectedReleaseCertSha256 =
    "daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6"

val resolvedVersionName =
    (project.findProperty("appVersionName") as? String)?.takeIf { it.isNotBlank() } ?: "0.2.33"
val resolvedBuildOffset =
    (project.findProperty("appBuildOffset") as? String)?.toIntOrNull() ?: 0
val resolvedVersionCode =
    (project.findProperty("appVersionCode") as? String)?.toIntOrNull()
        ?: computeSemVerVersionCode(resolvedVersionName, resolvedBuildOffset)
val expectedReleaseCertSha256 =
    (project.findProperty("expectedReleaseCertSha256") as? String)?.takeIf { it.isNotBlank() }
        ?: defaultExpectedReleaseCertSha256

val keystoreProps = Properties().apply {
    val propsFile = rootProject.file("keystore.properties")
    if (propsFile.exists()) {
        propsFile.inputStream().use { load(it) }
    }
}
val keystorePath = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
    ?: keystoreProps.getProperty("storeFile")?.takeIf { it.isNotBlank() }
val keystorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.takeIf { it.isNotBlank() }
    ?: keystoreProps.getProperty("storePassword")?.takeIf { it.isNotBlank() }
val keystoreAlias = System.getenv("ANDROID_KEY_ALIAS")?.takeIf { it.isNotBlank() }
    ?: keystoreProps.getProperty("keyAlias")?.takeIf { it.isNotBlank() }
val keystoreKeyPassword = System.getenv("ANDROID_KEY_PASSWORD")?.takeIf { it.isNotBlank() }
    ?: keystoreProps.getProperty("keyPassword")?.takeIf { it.isNotBlank() }
val keystoreFile = keystorePath?.let { path ->
    val direct = file(path)
    if (direct.exists()) direct else rootProject.file(path)
}
val hasReleaseKeystore = keystoreFile != null &&
    keystoreFile.exists() &&
    !keystorePassword.isNullOrBlank() &&
    !keystoreAlias.isNullOrBlank() &&
    !keystoreKeyPassword.isNullOrBlank()
val allowDebugReleaseSigning =
    project.findProperty("allowDebugReleaseSigning")?.toString()?.toBoolean() == true

android {
    namespace = "com.atrishub.atrisstream"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.atrishub.atrisstream"
        minSdk = 24
        targetSdk = 35
        versionCode = resolvedVersionCode
        versionName = resolvedVersionName
        buildConfigField(
            "String",
            "EXPECTED_RELEASE_CERT_SHA256",
            "\"$expectedReleaseCertSha256\""
        )
    }

    signingConfigs {
        if (hasReleaseKeystore) {
            create("release") {
                storeFile = keystoreFile
                storePassword = keystorePassword
                keyAlias = keystoreAlias
                keyPassword = keystoreKeyPassword
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            versionNameSuffix = "-debug"
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = when {
                hasReleaseKeystore -> signingConfigs.getByName("release")
                allowDebugReleaseSigning -> signingConfigs.getByName("debug")
                else -> null
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation(project(":core:model"))
    implementation(project(":core:network"))
    implementation(project(":core:database"))
    implementation(project(":core:source-engine"))
    implementation(project(":feature:player"))

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.lifecycle.runtime.ktx)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.profileinstaller)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.navigation.compose)
    implementation(libs.androidx.tvprovider)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)
    debugImplementation(libs.androidx.compose.ui.tooling)

    implementation(libs.androidx.tv.material)
    implementation(libs.androidx.tv.foundation)
    implementation(libs.coil.compose)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
}

gradle.taskGraph.whenReady {
    val releasePackagingTasks = setOf(
        "packageRelease",
        "assembleRelease",
        "bundleRelease",
        "packageReleaseUniversalApk"
    )
    val hasReleasePackaging = allTasks.any { task ->
        task.project.path == project.path && task.name in releasePackagingTasks
    }
    if (hasReleasePackaging && !hasReleaseKeystore && !allowDebugReleaseSigning) {
        throw GradleException(
            "Release signing keystore is required for release packaging. " +
                "Configure ANDROID_KEYSTORE_* env vars or root keystore.properties, " +
                "or pass -PallowDebugReleaseSigning=true for local/CI R8 verification only."
        )
    }
}
