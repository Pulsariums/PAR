import { VARIANTS } from './variants';

const variantOptions = (withNone: boolean): string =>
  (withNone ? '<option value="" data-i18n="b.none"></option>' : '') + VARIANTS.map((v) => `<option value="${v.id}" data-i18n="b.v.${v.id}"></option>`).join('');

const LIVE = ['fps', 'frame', 'par', 'comp', 'cpu', 'behind', 'ready', 'pending', 'lines', 'sprite', 'heap'] as const;
export type LiveKey = typeof LIVE[number];

/** Static markup of the bench (ids use the `b` prefix). Three coloured panes around the stage, the result under them. */
export const BENCH_HTML = `
<div class="bench-head">
  <h2 id="bTitle" data-i18n="b.title"></h2>
  <p class="lead" data-i18n="b.lead"></p>
</div>
<div class="bench" id="bench">
  <section class="bp bp-in" aria-labelledby="bInTitle">
    <h3 id="bInTitle" data-i18n="b.in"></h3>
    <div class="bdrop" id="bDrop">
      <p class="hint" data-i18n="b.drop"></p>
      <div class="brow">
        <label class="btn sm"><span data-i18n="b.sub"></span><input type="file" id="bSub" accept=".ass,.ssa" hidden /></label>
        <label class="btn sm"><span data-i18n="b.fonts"></span><input type="file" id="bFonts" accept=".ttf,.otf,.ttc,.otc,.woff,.woff2,.zip" multiple hidden /></label>
      </div>
    </div>
    <ul class="bfiles" id="bFiles"></ul>
    <div class="fld"><span data-i18n="b.source"></span>
      <div class="seg block" role="group" id="bSrc">
        <button type="button" data-src="virtual" aria-pressed="true" data-i18n="b.srcVirtual"></button>
        <button type="button" data-src="file" aria-pressed="false" data-i18n="b.srcFile"></button>
      </div>
    </div>
    <div class="bset" id="bVirtualRow">
      <label class="fld"><span data-i18n="b.vres"></span><select id="bRes">
        <option value="script" data-i18n="b.resScript"></option><option value="1920x1080">1920×1080</option><option value="1280x720">1280×720</option><option value="3840x2160">3840×2160</option>
      </select></label>
      <label class="fld"><span data-i18n="b.fps"></span><select id="bFps"><option>23.976</option><option>24</option><option>25</option><option>29.97</option><option>30</option><option>60</option></select></label>
    </div>
    <label class="btn sm" id="bVidRow" hidden><span data-i18n="b.pickVideo"></span><input type="file" id="bVid" accept="video/*,.mkv" hidden /></label>
    <p class="hint" id="bInfo" role="status"></p>
  </section>
  <section class="bp-stage">
    <div class="bstage" id="bStage"><canvas id="bCard" aria-hidden="true"></canvas><video id="bVideo" muted playsinline hidden></video></div>
    <div class="blive-bar">
      <button type="button" class="btn sm" id="bPlay" data-i18n="ctl.play"></button>
      <span class="mono" id="bTime">0:00</span>
      <dl class="blive" id="bLive">${LIVE.map((k) => `<div><dt data-i18n="b.l.${k}"></dt><dd class="mono" data-live="${k}">–</dd></div>`).join('')}</dl>
      <div class="bscrub">
        <input class="bseek" id="bSeek" type="range" min="0" max="1" step="0.01" value="0" disabled data-i18n-attr="aria-label:b.seek,title:b.seek" />
        <span class="mono bdur" id="bDur">/ 0:00</span>
      </div>
    </div>
    <p class="hint" id="bEnv"></p>
  </section>
  <section class="bp bp-reg" aria-labelledby="bRegTitle">
    <h3 id="bRegTitle" data-i18n="b.reg"></h3>
    <p class="hint" id="bRegHint" data-i18n="b.regNone"></p>
    <ul class="bregs" id="bRegs"></ul>
    <form class="brange" id="bRange">
      <label class="fld"><span data-i18n="b.from"></span><input id="bFrom" inputmode="decimal" placeholder="1:15" /></label>
      <label class="fld"><span data-i18n="b.to"></span><input id="bTo" inputmode="decimal" placeholder="1:28" /></label>
      <button type="submit" class="btn sm" data-i18n="b.add"></button>
    </form>
    <div class="bset">
      <label class="fld"><span data-i18n="b.setA"></span><select id="bVarA">${variantOptions(false)}</select></label>
      <label class="fld"><span data-i18n="b.setB"></span><select id="bVarB">${variantOptions(true)}</select></label>
      <label class="fld"><span data-i18n="b.repeat"></span><select id="bRepeat"><option>1</option><option>3</option><option>5</option></select></label>
      <label class="fld"><span data-i18n="b.cmpN"></span><select id="bCmp"><option>0</option><option selected>4</option><option>8</option></select></label>
    </div>
    <div class="brow">
      <button type="button" class="btn primary" id="bRun" data-i18n="b.run" disabled></button>
      <button type="button" class="btn" id="bStop" data-i18n="b.stop" hidden></button>
    </div>
    <p class="hint" id="bProg" role="status" aria-live="polite"></p>
    <details class="bfold" id="bAnalysis" hidden>
      <summary data-i18n="b.analysis"></summary>
      <pre class="bpre" id="bAnalysisText"></pre>
      <div class="brow">
        <button type="button" class="btn sm" id="bAnCopy" data-i18n="b.copyText"></button>
        <button type="button" class="btn sm" id="bAnSave" data-i18n="b.save"></button>
      </div>
    </details>
  </section>
  <section class="bp bp-res" aria-labelledby="bResTitle">
    <h3 id="bResTitle" data-i18n="b.res"></h3>
    <p class="hint" id="bResHint" data-i18n="b.resEmpty"></p>
    <p class="hint" id="bBaseInfo"></p>
    <div class="btable-wrap"><table class="btable" id="bTable"></table></div>
    <div class="bdetail" id="bDetail" hidden>
      <div class="bchart-box">
        <h4 id="bChartTitle"></h4>
        <canvas id="bChart" height="180"></canvas>
        <p class="hint blegend"><span class="k k-frame"></span><span data-i18n="b.g.frame"></span> <span class="k k-heap"></span><span data-i18n="b.g.heap"></span> <span class="k k-sprite"></span><span data-i18n="b.g.sprite"></span></p>
        <dl class="bkv" id="bKv"></dl>
      </div>
      <div id="bLong"></div>
    </div>
    <div id="bShots"></div>
    <div class="brow">
      <button type="button" class="btn sm" id="bCopy" data-i18n="b.copy" disabled></button>
      <button type="button" class="btn sm" id="bCopyText" data-i18n="b.copyText" disabled></button>
      <button type="button" class="btn sm" id="bSave" data-i18n="b.save" disabled></button>
      <button type="button" class="btn sm" id="bSetBase" data-i18n="b.setBase" disabled></button>
      <button type="button" class="btn sm" id="bPasteBase" data-i18n="b.pasteBase"></button>
      <button type="button" class="btn sm" id="bClearBase" data-i18n="b.clearBase" hidden></button>
    </div>
    <div class="bpaste" id="bPaste" hidden>
      <textarea id="bBaseText" rows="4" spellcheck="false"></textarea>
      <button type="button" class="btn sm" id="bBaseApply" data-i18n="b.apply"></button>
    </div>
    <p class="hint" data-i18n="b.auto"></p>
  </section>
</div>`;
