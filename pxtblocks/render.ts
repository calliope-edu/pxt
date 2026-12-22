/// <reference path="../built/pxtlib.d.ts" />
/// <reference path="../localtypings/pxteditor.d.ts" />

import * as Blockly from "blockly";
import { verticalAlign, flow, cleanUpBlocklySvg, splitSvg } from "./layout";
import { clearWithoutEvents, domToWorkspaceNoEvents, getDirectChildren } from "./importer";

let workspace: Blockly.WorkspaceSvg;
let blocklyDiv: HTMLElement;

export interface BlocksRenderOptions {
    emPixels?: number;
    layout?: pxt.editor.BlockLayout;
    clean?: boolean;
    aspectRatio?: number;
    packageId?: string;
    package?: string;
    snippetMode?: boolean;
    useViewWidth?: boolean;
    splitSvg?: boolean;
    forceCompilation?: boolean;
    generateSourceMap?: boolean;
    assets?: pxt.Map<string>;
}

export function initRenderingWorkspace() {
    if (!workspace) {
        blocklyDiv = document.createElement("div");
        blocklyDiv.style.position = "absolute";
        blocklyDiv.style.top = "0";
        blocklyDiv.style.left = "0";
        blocklyDiv.style.width = "1px";
        blocklyDiv.style.height = "1px";
        document.body.appendChild(blocklyDiv);
        workspace = Blockly.inject(blocklyDiv, {
            move: {
                scrollbars: false
            },
            readOnly: true,
            sounds: false,
            media: pxt.webConfig.commitCdnUrl + "blockly/media/",
            rtl: pxt.Util.isUserLanguageRtl(),
            renderer: "pxt"
        }) as Blockly.WorkspaceSvg;
    }

    clearWithoutEvents(workspace);
    return workspace;
}

export function cleanRenderingWorkspace() {
    // We re-use the workspace across renders, catch any errors so we know to
    // create a new workspace if there was an error
    if (workspace) workspace.dispose();
    workspace = undefined;
}

export function renderWorkspace(options: BlocksRenderOptions = { emPixels: 18, layout: pxt.editor.BlockLayout.Align }): Element {
    const layout = options.splitSvg ? pxt.editor.BlockLayout.Align : (options.layout || pxt.editor.BlockLayout.Flow);
    switch (layout) {
        case pxt.editor.BlockLayout.Align:
            verticalAlign(workspace, options.emPixels || 18); break;
        case pxt.editor.BlockLayout.Flow:
            flow(workspace, { ratio: options.aspectRatio, useViewWidth: options.useViewWidth }); break;
        case pxt.editor.BlockLayout.Clean:
            if ((<any>workspace).cleanUp_)
                (<any>workspace).cleanUp_();
            break;
        default: // do nothing
            break;
    }

    let metrics = workspace.getMetrics();

    const sourceSvg = blocklyDiv.querySelectorAll('svg')[0];
    const svg = sourceSvg.cloneNode(true) as SVGSVGElement;
    cleanUpBlocklySvg(svg, sourceSvg);

    pxt.U.toArray(svg.querySelectorAll('.blocklyBlockCanvas,.blocklyBubbleCanvas'))
        .forEach(el => el.setAttribute('transform', `translate(${-metrics.contentLeft}, ${-metrics.contentTop}) scale(1)`));

    svg.setAttribute('viewBox', `0 0 ${metrics.contentWidth} ${metrics.contentHeight}`)

    if (options.emPixels) {
        svg.style.width = (metrics.contentWidth / options.emPixels) + 'em';
        svg.style.height = (metrics.contentHeight / options.emPixels) + 'em';
    }

    return options.splitSvg
        ? splitSvg(svg, workspace, options.emPixels)
        : svg;
}

export function render(blocksXml: string, options: BlocksRenderOptions = { emPixels: 18, layout: pxt.editor.BlockLayout.Align }): Element {
    initRenderingWorkspace();
    let placeholders: string[] = [];
    try {
        let text = blocksXml || `<xml xmlns="http://www.w3.org/1999/xhtml"></xml>`;
        let xml = Blockly.utils.xml.textToDom(text);
        placeholders = definePlaceholderBlocks(xml);
        domToWorkspaceNoEvents(
            xml,
            workspace,
            { applyHideMetaComment: true }
        );

        return renderWorkspace(options);
    } catch (e) {
        pxt.reportException(e);
        return undefined;
    }
    finally {
        cleanRenderingWorkspace();
        placeholders.forEach(type => delete Blockly.Blocks[type]);
    }
}

/**
 * Blockly stops loading at the first block without a definition, which would lose all the other
 * blocks. Defines a gray block for each missing type, with the inputs and fields used in the xml.
 */
function definePlaceholderBlocks(xml: Element): string[] {
    const missing: pxt.Map<Element[]> = {};
    xml.querySelectorAll("block,shadow").forEach(el => {
        const type = el.getAttribute("type");
        if (type && !Blockly.Blocks[type]) (missing[type] = missing[type] || []).push(el);
    });

    for (const type of Object.keys(missing)) {
        const uses = missing[type];
        const names = (tag: string) => {
            const res = new Set<string>();
            uses.forEach(el => getDirectChildren(el, tag).forEach(child => res.add(child.getAttribute("name"))));
            return Array.from(res);
        };
        const isOutput = uses.some(el => el.parentElement?.tagName === "value");
        const isStatement = uses.some(el => /^(statement|next)$/.test(el.parentElement?.tagName) || !!getDirectChildren(el, "next").length);

        Blockly.Blocks[type] = {
            init: function (this: Blockly.Block) {
                this.setColour("#717171");
                const label = this.appendDummyInput().appendField(type);
                names("field").forEach(name => label.appendField(new Blockly.FieldLabel(""), name));
                names("value").forEach(name => this.appendValueInput(name));
                names("statement").forEach(name => this.appendStatementInput(name));
                this.setInputsInline(true);
                if (isOutput) {
                    this.setOutput(true);
                } else if (isStatement) {
                    this.setPreviousStatement(true);
                    this.setNextStatement(true);
                }
            }
        };
    }
    return Object.keys(missing);
}

export function blocksMetrics(ws: Blockly.WorkspaceSvg): { width: number; height: number; } {
    const blocks = ws.getTopBlocks(false);
    if (!blocks.length) return { width: 0, height: 0 };

    let m: { l: number, r: number, t: number, b: number } = undefined;
    blocks.forEach((b: Blockly.BlockSvg) => {
        const r = b.getBoundingRectangle();
        if (!m) m = { l: r.left, r: r.right, t: r.top, b: r.bottom }
        else {
            m.l = Math.min(m.l, r.left);
            m.r = Math.max(m.r, r.right);
            m.t = Math.min(m.t, r.top);
            m.b = Math.min(m.b, r.bottom);
        }
    })

    return {
        width: m.r - m.l,
        height: m.b - m.t
    };
}