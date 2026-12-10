package org.bramble.wallet.ui.onboarding

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import org.bramble.wallet.R
import org.bramble.wallet.design.BrambleIconName
import org.bramble.wallet.design.BrambleLayout
import org.bramble.wallet.design.BrambleRadius
import org.bramble.wallet.design.BrambleShadow
import org.bramble.wallet.design.BrambleSpace
import org.bramble.wallet.design.BrambleTypeScale
import org.bramble.wallet.design.BrambleWeight
import org.bramble.wallet.design.DeviceClass
import org.bramble.wallet.design.IconButton
import org.bramble.wallet.design.LocalDeviceClass
import org.bramble.wallet.design.LocalSkin
import org.bramble.wallet.design.LocalThemeChoice
import org.bramble.wallet.design.Medallion
import org.bramble.wallet.design.ThemeChoice
import org.bramble.wallet.design.brambleShadow
import org.bramble.wallet.design.textStyle
import org.bramble.wallet.design.toastAnchor
import org.bramble.wallet.ui.HEADLINE_TRACKING

// The onboarding surface from `styles-onboarding.ts`, ported from the iOS OnboardingScaffold:
// the brand landscape behind a solid panel card, each step laid out as back control, badge,
// heading, fields, and a CTA pinned to the foot.

/**
 * Share of `--bramble-text` in the midnight landscape multiply:
 * `color-mix(in srgb, var(--bramble-bg) 55%, var(--bramble-text))` in
 * `packages/presentation/wallet-ui/src/sidepanel/styles/onboarding/styles-onboarding.ts`.
 * Text at 45% composited over opaque bg is exactly that sRGB mix (iOS composes it the same way).
 */
private const val LANDSCAPE_TEXT_MIX = 0.45f

/**
 * `body.onboarding-surface`: the extension's landscape (copied from
 * `apps/extension/public/brand` into generated resources at build time, never committed),
 * multiplied down in the midnight skin. Decorative.
 */
@Composable
fun OnboardingBackdrop() {
    val skin = LocalSkin.current
    val dark = LocalThemeChoice.current == ThemeChoice.DARK
    Box(Modifier.fillMaxSize().background(skin.panel)) {
        Image(
            painterResource(R.drawable.onboarding_landscape),
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
        if (dark) {
            val mix = skin.text.copy(alpha = LANDSCAPE_TEXT_MIX).compositeOver(skin.bg)
            Canvas(Modifier.fillMaxSize()) { drawRect(mix, blendMode = BlendMode.Multiply) }
        }
    }
}

/**
 * `.onboarding-wizard`: the solid card the steps live in, clear of system bars and the keyboard.
 * It reads the window's [DeviceClass] and provides it to the steps: at phone width
 * (`max-width: 520px`) the card is full-bleed, with no margin, radius or shadow, as on iOS. The
 * class comes from the configuration, not `BoxWithConstraints`: subcomposing every step in layout
 * left the CTA's bounds a frame stale, and a device test's tap on Continue missed it.
 */
@Composable
fun BoxScope.OnboardingCard(content: @Composable BoxScope.() -> Unit) {
    val skin = LocalSkin.current
    val configuration = LocalConfiguration.current
    val device = DeviceClass.resolve(configuration.screenWidthDp.dp, configuration.screenHeightDp.dp)
    val card =
        if (device.phone) {
            Modifier
                .matchParentSize()
                .background(skin.panel)
                .safeDrawingPadding()
                .imePadding()
                .clipToBounds()
        } else {
            val shape = RoundedCornerShape(BrambleRadius.xl)
            Modifier
                .align(Alignment.Center)
                .safeDrawingPadding()
                .imePadding()
                .padding(horizontal = BrambleSpace.md, vertical = BrambleSpace.sm)
                .widthIn(max = BrambleLayout.cardMaxWidth)
                .fillMaxSize()
                .brambleShadow(BrambleShadow.md, shape)
                .background(skin.panel, shape)
                .clip(shape)
        }
    CompositionLocalProvider(LocalDeviceClass provides device) { Box(card, content = content) }
}

/**
 * A step's paddings for the window's [DeviceClass] (iOS `OnboardingInsets`): the phone gutter at
 * phone width, and the compact head and foot on a short window.
 *
 * @property gutter The step's side padding.
 * @property headTopWithBack The heading's top padding when a back control sits above it.
 * @property headBottom The heading's bottom padding.
 * @property foot The padding under the CTA.
 */
internal data class OnboardingInsets(
    val gutter: Dp,
    val headTopWithBack: Dp,
    val headBottom: Dp,
    val foot: Dp,
)

/** The step paddings for [device]: base, `max-width: 520px`, `max-height: 760px`. */
internal fun onboardingInsets(device: DeviceClass): OnboardingInsets =
    OnboardingInsets(
        gutter = if (device.phone) BrambleLayout.onboardingGutterPhone else BrambleLayout.onboardingGutter,
        headTopWithBack =
            if (device.short) {
                BrambleLayout.onboardingHeadTopWithBackShort
            } else {
                BrambleLayout.onboardingHeadTopWithBack
            },
        headBottom = if (device.short) BrambleSpace.sm else BrambleSpace.md,
        foot = if (device.short) BrambleLayout.onboardingFootShort else BrambleLayout.onboardingFoot,
    )

/**
 * `.onboarding-step-head`'s content.
 *
 * @property icon The medallion glyph.
 * @property title The step heading.
 * @property lede The one-line explanation under the heading.
 */
data class StepHeading(
    val icon: BrambleIconName,
    val title: String,
    val lede: String,
)

/** `.onboarding-step`: back control, `.onboarding-step-head`, body, and `.onboarding-step-cta`. */
@Composable
fun OnboardingStep(
    back: (() -> Unit)?,
    heading: StepHeading,
    content: @Composable ColumnScope.() -> Unit,
    cta: @Composable ColumnScope.() -> Unit,
) {
    val skin = LocalSkin.current
    val insets = onboardingInsets(LocalDeviceClass.current)
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            Column(
                Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = insets.gutter)
                    .padding(top = BrambleLayout.onboardingTop),
                verticalArrangement = Arrangement.spacedBy(BrambleSpace.lg),
            ) {
                Column(
                    Modifier.fillMaxWidth().padding(
                        top = if (back == null) BrambleSpace.lg else insets.headTopWithBack,
                        bottom = insets.headBottom,
                    ),
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
                ) {
                    Box(Modifier.padding(bottom = BrambleSpace.sm)) { Medallion(heading.icon) }
                    Text(
                        heading.title,
                        color = skin.text,
                        textAlign = TextAlign.Center,
                        style = textStyle(BrambleTypeScale.headline, BrambleWeight.heavy, HEADLINE_TRACKING),
                    )
                    Text(
                        heading.lede,
                        color = skin.muted,
                        textAlign = TextAlign.Center,
                        style = textStyle(BrambleTypeScale.body),
                    )
                }
                content()
            }
            if (back != null) {
                Box(Modifier.padding(start = BrambleSpace.lg, top = BrambleSpace.lg)) {
                    IconButton(BrambleIconName.CHEVRON_LEFT, "Back", tint = skin.muted, onClick = back)
                }
            }
        }
        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = insets.gutter)
                .padding(top = BrambleSpace.lg, bottom = insets.foot)
                .toastAnchor(), // toasts stack above the step's foot action
            verticalArrangement = Arrangement.spacedBy(BrambleSpace.sm),
            content = cta,
        )
    }
}

/** `.onboarding-inline-action`: a muted caption-sized text button. */
@Composable
fun InlineAction(
    title: String,
    onClick: () -> Unit,
) {
    Box(
        Modifier
            .heightIn(min = BrambleLayout.inlineActionHeight)
            .clickable(role = Role.Button, onClick = onClick)
            .padding(horizontal = BrambleSpace.md),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            title,
            color = LocalSkin.current.muted,
            style = textStyle(BrambleTypeScale.caption, BrambleWeight.semibold),
        )
    }
}
