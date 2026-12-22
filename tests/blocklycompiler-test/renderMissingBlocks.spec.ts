import * as Blockly from "blockly";
import { render } from "../../pxtblocks";

describe("rendering blocks without a definition", () => {
    const known = "render_test_known";
    const missing = ["render_test_event", "render_test_statement", "render_test_value"];

    before(() => {
        Blockly.Blocks[known] = {
            init: function (this: Blockly.Block) {
                this.appendValueInput("VALUE").appendField("known");
                this.setPreviousStatement(true);
                this.setNextStatement(true);
            }
        };
    });

    after(() => {
        delete Blockly.Blocks[known];
    });

    function renderTexts(xml: string) {
        const svg = render(`<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`);
        chai.assert(!!svg, "nothing rendered");
        chai.assert(!/^0 0 0 0$/.test(svg.getAttribute("viewBox")), "rendered blocks have no size");
        return Array.from(svg.querySelectorAll("text")).map(el => el.textContent.replace(/\u00a0/g, " "));
    }

    it("should keep the blocks before, inside of and after them", () => {
        const texts = renderTexts(`
            <block type="${known}"><next>
                <block type="render_test_statement"><field name="fruit">lemon</field><next>
                    <block type="${known}"><value name="VALUE">
                        <block type="render_test_value"></block>
                    </value></block>
                </next></block>
            </next></block>
            <block type="render_test_event"><statement name="HANDLER"><block type="${known}"></block></statement></block>`);

        chai.assert.equal(texts.filter(text => text === "known").length, 3);
        chai.assert.includeMembers(texts, [...missing, "lemon"]);
    });

    it("should not leave definitions behind", () => {
        renderTexts(`<block type="render_test_event"></block>`);
        missing.forEach(type => chai.assert(!Blockly.Blocks[type], `${type} is still defined`));
    });
});
