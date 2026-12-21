package org.bramble.wallet

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Source rules the repository's TypeScript gates cannot see in Kotlin (runs from the app module):
 * UI code uses tokens only (colour and size literals live in `design/`), nothing logs, no window
 * opts out of `FLAG_SECURE`, no `Popup` is used, every secret goes through the one `SecretField`,
 * nothing is kept in saved-instance state, including the navigation stack, and the store's data
 * layer does not depend on Compose.
 */
class SourceHygieneTest {
    private val root = File("src/main/java/org/bramble/wallet")

    private fun sources(): List<File> = root.walkTopDown().filter { it.isFile && it.extension == "kt" }.toList()

    private fun violations(
        files: List<File>,
        pattern: Regex,
    ): List<String> =
        files.flatMap { file ->
            file.readLines().mapIndexedNotNull { index, line ->
                if (pattern.containsMatchIn(line)) "${file.relativeTo(root)}:${index + 1}: ${line.trim()}" else null
            }
        }

    @Test
    fun scansTheAppSources() {
        assertTrue("run from the app module", sources().size > 20)
    }

    @Test
    fun uiUsesTokensOnly() {
        val outsideDesign = sources().filterNot { it.relativeTo(root).path.startsWith("design") }
        val literals = Regex("""Color\(0x|#[0-9a-fA-F]{6}\b|\b\d+(\.\d+)?\.(dp|sp)\b""")
        assertEquals(emptyList<String>(), violations(outsideDesign, literals))
    }

    @Test
    fun nothingLogs() {
        assertEquals(
            emptyList<String>(),
            violations(sources(), Regex("""\bLog\.[a-z]+\(|android\.util\.Log\b|\bprintln\(|printStackTrace\(""")),
        )
    }

    @Test
    fun noFlagSecureOptOutOrPopup() {
        assertEquals(
            emptyList<String>(),
            violations(sources(), Regex("""SecureFlagPolicy\.SecureOff|\bPopup\(|clearFlags\(""")),
        )
    }

    @Test
    fun secretsGoThroughSecretField() {
        // One hardened input (design/SecretField.kt): no Compose text field and no second
        // EditText or IME interceptor anywhere else can take a passphrase or a phrase word.
        val others = sources().filterNot { it.relativeTo(root).invariantSeparatorsPath == "design/SecretField.kt" }
        val inputs = Regex("""\b(Basic|Outlined)?TextField\(|\bEditText\(|InterceptPlatformTextInput""")
        assertEquals(emptyList<String>(), violations(others, inputs))
    }

    @Test
    fun nothingInSavedInstanceState() {
        assertEquals(
            emptyList<String>(),
            violations(sources(), Regex("""\brememberSaveable\b|onSaveInstanceState\(outState""")),
        )
    }

    @Test
    fun navigationStackStaysInMemory() {
        // T10: the back stack lives in AppViewModel and is never serialized, so no key, typed
        // input or ViewModel state can reach the saved-instance Bundle, and a process death
        // returns to Home.
        assertEquals(
            "T10: the back stack and ViewModel state stay out of saved-instance state",
            emptyList<String>(),
            violations(sources(), Regex("""\brememberNavBackStack\b|@Serializable\b|\bSavedStateHandle\b""")),
        )
    }

    @Test
    fun dataLayerStaysOffCompose() {
        // #1251: the store and its data sub-stores publish StateFlow; screens collect them.
        val stores =
            setOf(
                "CoreCalls.kt",
                "FeatureFlagStore.kt",
                "WalletModels.kt",
                "coordination/CoordinationStore.kt",
                "portfolio/PortfolioStore.kt",
                "portfolio/PortfolioValues.kt",
                "privacy/PrivacyModel.kt",
            )
        val data =
            sources().filter {
                val path = it.relativeTo(root).invariantSeparatorsPath
                path in stores || Regex("""WalletStore\w*\.kt""").matches(path)
            }
        assertTrue("the data layer is found", data.size >= stores.size + 1)
        assertEquals(
            "#1251: the data layer exposes StateFlow and imports nothing from androidx.compose",
            emptyList<String>(),
            violations(data, Regex("""^import androidx\.compose\.""")),
        )
    }
}
