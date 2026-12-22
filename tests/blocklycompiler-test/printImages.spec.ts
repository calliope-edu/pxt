import * as Blockly from "blockly";
import { addPrintImagesAsync, FieldColorNumber } from "../../pxtblocks";

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";

function picture(...colors: string[]) {
    const canvas = document.createElement("canvas");
    canvas.width = 200 * colors.length;
    canvas.height = 200;
    const ctx = canvas.getContext("2d");
    colors.forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(i * 200, 0, 200, 200);
    });
    return canvas.toDataURL();
}

async function readPixelsAsync(href: string, count: number) {
    const img = await pxt.BrowserUtils.loadImageAsync(href);
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const res: number[][] = [];
    for (let i = 0; i < count; i++) {
        res.push(Array.from(ctx.getImageData(i * 200 + 100, 100, 1, 1).data));
    }
    return res;
}

describe("print images", () => {
    let svg: SVGSVGElement;

    function addFieldImage(href: string) {
        const field = document.createElementNS(SVG_NAMESPACE, "g");
        field.setAttribute("class", "blocklyField blocklyDropdownField");
        const image = document.createElementNS(SVG_NAMESPACE, "image");
        image.setAttributeNS(XLINK_NAMESPACE, "xlink:href", href);
        field.appendChild(image);
        svg.appendChild(field);
        return image;
    }

    const printImages = () => Array.from(svg.querySelectorAll(".pxtPrintOnlyImage"));

    beforeEach(() => {
        svg = document.createElementNS(SVG_NAMESPACE, "svg");
    });

    it("adds a black copy of a white picture and keeps its shades", async () => {
        const image = addFieldImage(picture("#ffffff", "rgba(0, 0, 0, 0.2)"));
        await addPrintImagesAsync(svg);

        chai.expect(printImages().length).equals(1);
        const copy = printImages()[0];
        chai.expect(copy.previousSibling).equals(image);
        chai.expect(copy.getAttribute("display")).equals("none");
        chai.expect(image.classList.contains("pxtScreenOnlyImage")).equals(true);

        const pixels = await readPixelsAsync(copy.getAttributeNS(XLINK_NAMESPACE, "href"), 2);
        chai.expect(pixels).deep.equals([[0, 0, 0, 255], [0, 0, 0, 51]]);
    });

    it("leaves colored and dark pictures alone", async () => {
        const images = [picture("#ffffff", "#ff0000"), picture("#ffff00"), picture("#ffffff", "#000000")].map(addFieldImage);
        await addPrintImagesAsync(svg);

        chai.expect(printImages().length).equals(0);
        images.forEach(image => chai.expect(image.classList.contains("pxtScreenOnlyImage")).equals(false));
    });

    it("skips buttons, missing pictures and pictures that fail to load", async () => {
        addFieldImage(picture("#ffffff")).style.cursor = "pointer";
        addFieldImage("");
        addFieldImage("data:image/png;base64,AAAA");
        await addPrintImagesAsync(svg);

        chai.expect(printImages().length).equals(0);
    });

    it("adds only one copy when it runs again", async () => {
        addFieldImage(picture("#ffffff"));
        await Promise.all([addPrintImagesAsync(svg), addPrintImagesAsync(svg)]);
        await addPrintImagesAsync(svg);

        chai.expect(printImages().length).equals(1);
    });
});

describe("color field in print", () => {
    it("marks blocks that only show a color", () => {
        const div = document.createElement("div");
        document.body.appendChild(div);
        const workspace = Blockly.inject(div, { renderer: "pxt" });
        try {
            Blockly.Blocks["print_test_color"] = {
                init: function () {
                    this.appendDummyInput().appendField(new FieldColorNumber("0xff0000", { blocksInfo: undefined, colours: '["#ff0000","#00ff00"]' }), "COLOR");
                    this.setOutput(true);
                }
            };
            const block = workspace.newBlock("print_test_color");
            block.initSvg();
            block.render();

            const path = block.pathObject.svgPath;
            chai.expect(path.classList.contains("pxtColourFieldPath")).equals(true);
            chai.expect(path.getAttribute("fill")).equals("#ff0000");
        }
        finally {
            workspace.dispose();
            div.remove();
            delete Blockly.Blocks["print_test_color"];
        }
    });
});
