/// <reference path="../built/pxtlib.d.ts" />

const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

/** Marks a white picture; hidden in print by theme/print.less */
const SCREEN_ONLY_CLASS = "pxtScreenOnlyImage";
/** Marks its black copy; hidden on screen and shown in print by theme/print.less */
const PRINT_ONLY_CLASS = "pxtPrintOnlyImage";

// Pictures are redrawn at least this wide, because the dropdown arrows are tiny vector images
const MIN_PRINT_WIDTH = 200;

// Pixels below this alpha are shades, for example the LEDs that are off in an icon
const OPAQUE_ALPHA = 128;
const MIN_WHITE = 200;

const printImageCache: pxt.Map<Promise<string>> = {};

/**
 * Print styles paint all blocks white, so white pictures in fields (icons, dropdown arrows)
 * would vanish on paper. This adds a black copy next to each of them that only shows in print.
 * All other pictures are left alone.
 *
 * CSS filters can't do this: Safari ignores them on images inside of an SVG, and
 * they can't tell a white icon from a colored picture.
 */
export async function addPrintImagesAsync(root: ParentNode): Promise<void> {
    const images = pxt.Util.toArray(root.querySelectorAll<SVGImageElement>(".blocklyField image"))
        .filter(image => !image.classList.contains(SCREEN_ONLY_CLASS)
            && !image.classList.contains(PRINT_ONLY_CLASS)
            // these are buttons (e.g. + and -), which are of no use on paper
            && image.style.cursor !== "pointer");

    await Promise.all(images.map(async image => {
        const href = image.getAttributeNS(XLINK_NAMESPACE, "href") || image.getAttribute("href");
        const printHref = href && await getPrintImageAsync(href);
        if (!printHref || image.classList.contains(SCREEN_ONLY_CLASS)) return;

        const printImage = image.cloneNode() as SVGImageElement;
        printImage.removeAttribute("id");
        printImage.removeAttribute("href");
        printImage.setAttributeNS(XLINK_NAMESPACE, "xlink:href", printHref);
        printImage.setAttribute("aria-hidden", "true");
        // Not only in the stylesheet, so that it never shows where that is missing
        printImage.setAttribute("display", "none");
        printImage.classList.add(PRINT_ONLY_CLASS);
        image.classList.add(SCREEN_ONLY_CLASS);
        image.parentNode.insertBefore(printImage, image.nextSibling);
    }));
}

/**
 * Resolves to a black version of a white picture, or to undefined for any other picture
 */
function getPrintImageAsync(href: string): Promise<string> {
    if (!printImageCache[href]) printImageCache[href] = createPrintImageAsync(href);
    return printImageCache[href];
}

async function createPrintImageAsync(href: string): Promise<string> {
    try {
        const img = await pxt.BrowserUtils.loadImageAsync(href);
        if (!img?.naturalWidth || !img.naturalHeight) return undefined;

        const scale = Math.max(1, MIN_PRINT_WIDTH / img.naturalWidth);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.naturalWidth * scale);
        canvas.height = Math.round(img.naturalHeight * scale);
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
        if (!blackenWhitePixels(pixels.data)) return undefined;

        ctx.putImageData(pixels, 0, 0);
        return canvas.toDataURL("image/png");
    }
    catch (e) {
        // The picture failed to load or is from another origin: print it as it is
        pxt.debug(`print: can't read image ${href.slice(0, 100)}`);
        return undefined;
    }
}

/**
 * Turns the pixels of a white picture black, keeping their transparency.
 * Returns false if the picture is not a white one.
 */
function blackenWhitePixels(data: Uint8ClampedArray): boolean {
    let hasWhite = false;
    for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] >= OPAQUE_ALPHA) {
            if (Math.min(data[i], data[i + 1], data[i + 2]) < MIN_WHITE) return false;
            hasWhite = true;
        }
        data[i] = data[i + 1] = data[i + 2] = 0;
    }
    return hasWhite;
}
