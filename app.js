// ============================================================================
// 《希的高考地理上帝视角》 V1 · 核心交互与指挥引擎
// ============================================================================

(function () {
  const D = window.GEO_DATA;
  const STORAGE_KEY = 'xi_geo_godview_v1';
  const LEGACY_KEY = 'gd_geo_radar_v1';
  const BRICK_IDS = Object.keys(D.BRICKS);
  const DAY_MS = 24 * 3600 * 1000;
  const REVIEW_DAYS = [7, 21, 45]; // 第1、2、3轮抗遗忘保鲜天数

  let state = {
    theme: 'light',
    mode: 'core',            // 'core' = 高性价比主盘(藏T3), 'all' = 完整全图
    onboardDismissed: false, // 3分钟摸底横幅是否收起
    brickStatus: {},         // id -> { st: 0|1|2, ts: number, rev: number }
    rootFlags: {},           // rootId -> boolean (标红待补的初中病根)
    patches: JSON.parse(JSON.stringify(D.DEFAULT_PATCHES)),
    openModules: { m_tool: true, m_atmo: true },
    openPoints: {},
    brickFilter: 'all',
    brickQuery: '',
    unsavedChanges: 0,
    lastBackupTs: 0
  };

  let pendingUrlSnapshot = null;

  // ==================== 旧概念版进度无损迁移 ====================
  function migrateFromLegacyIfNeeded() {
    try {
      const legacyRaw = localStorage.getItem(LEGACY_KEY);
      if (!legacyRaw) return false;
      const old = JSON.parse(legacyRaw);
      if (!old || typeof old !== 'object') return false;

      if (old.theme === 'dark' || old.theme === 'light') state.theme = old.theme;
      if (old.mode === 'core' || old.mode === 'all') state.mode = old.mode;

      const brickMap = {
        b_contour: 'b_contour',
        b_thermal: 'b_thermal',
        b_pressure: 'b_pressure',
        b_front: 'b_front',
        b_water_bal: 'b_water_bal',
        b_current: 'b_current',
        b_landform_in: 'b_landform_in',
        b_landform_out: 'b_landform_out',
        b_integrity: 'b_integrity',
        b_loc_nat: 'b_loc_nat',
        b_loc_hum: 'b_loc_hum',
        b_pop_city: 'b_pop_space',
        b_sustain: 'b_sustain_sec',
        b_earth_motion: 'b_earth_rule'
      };

      if (old.brickStatus) {
        Object.keys(old.brickStatus).forEach(oldId => {
          const newId = brickMap[oldId];
          const val = old.brickStatus[oldId];
          if (newId && val && typeof val.st === 'number') {
            state.brickStatus[newId] = {
              st: val.st,
              ts: val.ts || (val.st === 2 ? Date.now() : 0),
              rev: val.st === 2 ? 1 : 0
            };
          }
        });
      }

      const rootMap = {
        r_latlon: 'r_latlon_hem',
        r_coriolis: 'r_coriolis',
        r_season: 'r_season_opp',
        r_cn_mt: 'r_cn_terrain',
        r_cn_river: 'r_cn_water_clim',
        r_cn_prov: 'r_cn_region',
        r_world_base: 'r_world_map'
      };

      if (old.rescueFlag) {
        Object.keys(old.rescueFlag).forEach(oldRid => {
          if (old.rescueFlag[oldRid] && rootMap[oldRid]) {
            state.rootFlags[rootMap[oldRid]] = true;
          }
        });
      }

      if (Array.isArray(old.patches)) {
        const existingTerms = new Set(state.patches.map(p => p.term));
        old.patches.forEach(op => {
          if (op && op.term && op.term !== '辐射逆温' && op.term !== '盐结晶风化' && !existingTerms.has(op.term)) {
            state.patches.unshift({
              id: op.id || Date.now() + Math.floor(Math.random() * 1000),
              term: op.term,
              tag: '旧版记录迁入',
              note: '',
              done: !!op.done
            });
          }
        });
      }
      return true;
    } catch (e) {
      return false;
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        state = { ...state, ...parsed };
      } else {
        const migrated = migrateFromLegacyIfNeeded();
        if (migrated) saveState(false);
      }
    } catch (e) {}
    applyTheme();
    initPersistentStorage();
    checkUrlSnapshotHash();
  }

  function saveState(markChange = true) {
    if (markChange) {
      state.unsavedChanges = (state.unsavedChanges || 0) + 1;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {}
    updateVaultDot();
  }

  async function initPersistentStorage() {
    const badge = document.getElementById('persistStatusBadge');
    if (!navigator.storage || !navigator.storage.persist) {
      if (badge) badge.textContent = '本地缓存 · 建议定期复制口令';
      return;
    }
    try {
      let persisted = await navigator.storage.persisted();
      if (!persisted) persisted = await navigator.storage.persist();
      if (badge) {
        badge.textContent = persisted ? '已开启浏览器防清理保护' : '标准本地存储 · 建议存口令';
        if (persisted) badge.className = 'tag tag-green';
      }
    } catch (e) {}
  }

  // ==================== 状态与抗遗忘周期计算 ====================
  function getBrickObj(id) {
    const o = state.brickStatus[id];
    if (!o) return { st: 0, ts: 0, rev: 0 };
    return { st: o.st || 0, ts: o.ts || 0, rev: o.rev || 0 };
  }

  function getReviewLimitDays(rev) {
    const idx = Math.max(0, Math.min((rev || 1) - 1, REVIEW_DAYS.length - 1));
    return REVIEW_DAYS[idx];
  }

  function isDueForReview(id) {
    const o = getBrickObj(id);
    if (o.st !== 2 || !o.ts) return false;
    const limitMs = getReviewLimitDays(o.rev) * DAY_MS;
    return (Date.now() - o.ts) >= limitMs;
  }

  function getDaysLeftForReview(id) {
    const o = getBrickObj(id);
    if (o.st !== 2 || !o.ts) return 0;
    const limitMs = getReviewLimitDays(o.rev) * DAY_MS;
    const rem = limitMs - (Date.now() - o.ts);
    return Math.max(0, Math.ceil(rem / DAY_MS));
  }

  function getActiveBricks() {
    return Object.values(D.BRICKS).filter(b => state.mode === 'all' || b.core !== false);
  }

  function getLinkedPoints(brickId) {
    const list = [];
    D.MODULES.forEach(m => {
      m.points.forEach(p => {
        if (state.mode === 'core' && p.core === false) return;
        if (p.bricks.includes(brickId)) {
          list.push({ modTitle: m.title, modId: m.id, point: p });
        }
      });
    });
    return list;
  }

  function getUnmetPrereqs(brick) {
    return (brick.prereqs || []).filter(pid => getBrickObj(pid).st === 0);
  }

  // ==================== 短口令编码 / 解码 (三重防丢核心) ====================
  function utf8ToBase64Url(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach(b => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlToUtf8(b64url) {
    let b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function encodeSnapshotCode() {
    // 紧凑数组编码：默认内置补丁若未改文字仅存 [id, done]，使微信口令缩短至 ~160 字符！
    const nowDay = Math.floor(Date.now() / DAY_MS);
    const bArr = BRICK_IDS.map(id => {
      const o = getBrickObj(id);
      if (o.st === 0) return 0;
      if (o.st === 1) return 1;
      const daysAgo = o.ts ? Math.max(0, nowDay - Math.floor(o.ts / DAY_MS)) : 0;
      return [2, daysAgo, o.rev || 1];
    });
    const rootKeys = Object.keys(D.ROOTS);
    const rArr = rootKeys.map((rid, idx) => state.rootFlags[rid] ? idx : -1).filter(i => i >= 0);

    const defMap = {};
    D.DEFAULT_PATCHES.forEach(dp => { defMap[dp.id] = dp; });
    const pArr = (state.patches || []).map(p => {
      const dp = defMap[p.id];
      if (dp && dp.term === p.term && dp.note === p.note) {
        return [p.id, p.done ? 1 : 0];
      }
      return [p.term, p.tag || '', p.note || '', p.done ? 1 : 0];
    });

    const payload = {
      v: 1,
      d: nowDay,
      t: state.theme === 'dark' ? 1 : 0,
      m: state.mode === 'all' ? 1 : 0,
      b: bArr,
      r: rArr,
      p: pArr
    };
    return 'XI1.' + utf8ToBase64Url(JSON.stringify(payload));
  }

  function decodeSnapshotCode(rawText) {
    if (!rawText || typeof rawText !== 'string') return null;
    const match = rawText.match(/XI1\.[A-Za-z0-9_-]+/);
    if (!match) return null;
    const token = match[0].slice(4);
    const payload = JSON.parse(base64UrlToUtf8(token));
    if (!payload || payload.v !== 1 || !Array.isArray(payload.b)) return null;

    const baseDay = payload.d || Math.floor(Date.now() / DAY_MS);
    const brickStatus = {};
    let greenCnt = 0;
    let yellowCnt = 0;

    BRICK_IDS.forEach((id, idx) => {
      const item = payload.b[idx];
      if (item === 1) {
        brickStatus[id] = { st: 1, ts: 0, rev: 0 };
        yellowCnt++;
      } else if (Array.isArray(item) && item[0] === 2) {
        const savedDay = baseDay - (item[1] || 0);
        brickStatus[id] = { st: 2, ts: savedDay * DAY_MS, rev: item[2] || 1 };
        greenCnt++;
      }
    });

    const rootKeys = Object.keys(D.ROOTS);
    const rootFlags = {};
    (payload.r || []).forEach(rIdx => {
      if (rootKeys[rIdx]) rootFlags[rootKeys[rIdx]] = true;
    });

    const defMap = {};
    D.DEFAULT_PATCHES.forEach(dp => { defMap[dp.id] = dp; });
    const patches = (payload.p || []).map((arr, i) => {
      if (Array.isArray(arr) && arr.length === 2 && typeof arr[0] === 'number' && defMap[arr[0]]) {
        const dp = defMap[arr[0]];
        return { id: dp.id, term: dp.term, tag: dp.tag, note: dp.note, done: !!arr[1] };
      }
      return {
        id: Date.now() + i,
        term: arr[0] || '',
        tag: arr[1] || '',
        note: arr[2] || '',
        done: !!arr[3]
      };
    }).filter(p => p.term);

    return {
      theme: payload.t === 1 ? 'dark' : 'light',
      mode: payload.m === 1 ? 'all' : 'core',
      brickStatus,
      rootFlags,
      patches,
      summary: { greenCnt, yellowCnt, patchCnt: patches.length }
    };
  }

  function applyDecodedSnapshot(snap) {
    state.theme = snap.theme;
    state.mode = snap.mode;
    state.brickStatus = snap.brickStatus;
    state.rootFlags = snap.rootFlags;
    state.patches = snap.patches;
    state.onboardDismissed = true;
    state.unsavedChanges = 0;
    state.lastBackupTs = Date.now();
    applyTheme();
    syncModeButtons();
    saveState(false);
    renderAll();
  }

  function checkUrlSnapshotHash() {
    const h = window.location.hash || '';
    if (!h.includes('save=XI1.')) return;
    try {
      const snap = decodeSnapshotCode(decodeURIComponent(h));
      if (snap) {
        pendingUrlSnapshot = snap;
        openUrlRestoreSheet(snap);
      }
    } catch (e) {}
  }

  // ==================== HTML 转义工具 ====================
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // ==================== 外部 AI 防超纲指令生成器 ====================
  function buildBrickPrompt(brickId, mode) {
    const b = D.BRICKS[brickId];
    const header = `【我的背景】我是广东清远2027届高考文科自学生，地理零基础（初中常识都可能漏），广东高考是等级赋分制，我主攻基础+中档高性价比提分。\n【当前攻克底砖】${b.name}（广东真题曾考：${b.gdYears.join('、')}）\n【✅ 学到这就够】${b.enough}\n【⛔ 严格止损红线】${b.stop}\n\n`;

    if (mode === 'learn') {
      return header +
        `请你严格按以下4步教我，禁止长篇大论抄教材、禁止突破上面的止损红线：\n` +
        `1. 【生活/初中直觉破冰】先用1个生活中的大白话例子（比如烧水、冰可乐冒汗、清远本地天气地形等）让我秒懂它到底在讲啥；\n` +
        `2. 【唯一核心因果链】用“A → B → C”箭头把底层机制拆清楚（不超过6行）；\n` +
        `3. 【广东卷黑话翻译表】列出3组“真题材料/图表里常出现的暗示词 → 我该写进答案的规范采分术语”；\n` +
        `4. 【停手测试】最后只问我1个一句话小问题检验我真懂没，等我回答后再点评。`;
    }
    if (mode === 'quiz') {
      return header +
        `我刚学完这块底砖，特别怕“看懂讲解一时爽、一做真题就卡壳（假学会）”。\n` +
        `请你模仿2024-2026年广东高考地理“反死背模板、重具体情境过程”的命题风格：\n` +
        `1. 给我编1段100~140字左右的真实区域微材料（可带简短文字版图表数据描述），只设1个6分简答小问或1道四选一选择题；\n` +
        `2. ⚠️ 绝对不要先给答案和提示！停下来等我作答；\n` +
        `3. 等我回复我的答案后，你再按广东高考“踩点给分”标准给我打分，指出我哪个词翻译得好、漏了材料里哪条线索。`;
    }
    if (mode === 'dig') {
      return header +
        `我正在拆一道和【${b.name}】有关的广东地理真题，看着标准答案还是有点懵。\n` +
        `我马上把【题目材料/截图 + 标准答案】发给你，请你帮我做3件事：\n` +
        `1. 【答案连线找证据】把标准答案里的每一个采分点，逐一指给我看它是从题干哪句话或图里哪个细节“翻译”出来的；\n` +
        `2. 【挖到底层病根】直白告诉我，我没想出来是因为高中机制链断了，还是缺了某个初中地理/物理化学常识？用3句话补上这个病根；\n` +
        `3. 【考场蹭分招】如果考场上遇到同款陌生题实在想不全，怎么靠材料抠词稳蹭一半以上分数？`;
    }
    return header +
      `请跟我玩一个“60秒防遗忘快问快答”：围绕【${b.name}】连出3道一句话快筛题（比如给我一句真题材料让我秒翻成地理术语，或者判断一个常见因果陷阱对不对）。一次只发3道短题，绝不先给答案，等我答完一次性批改！`;
  }

  function buildRootPrompt(rootId) {
    const r = D.ROOTS[rootId];
    return `我是广东2027届高考文科零基础自学生，学高中地理时发现自己卡在最底层的初中/生活理化常识病根：【${r.name}】。\n` +
      `请你只针对这一个点（重点讲清：${r.aiFocus}）：\n` +
      `1. 用初中生能1分钟听懂的生活大白话和画面感讲透，严禁扯复杂公式和无关章节；\n` +
      `2. 告诉我高考地理卷里最爱怎么拿这个常识给我设坑；\n` +
      `3. 出1个3秒就能答的直觉小问题考我一下，讲完立刻打住！`;
  }

  function buildPatchPrompt(term, tag) {
    return `我是广东新高考地理自学生，正在用“答案倒推法”拆广东真题，遇到了一个陌生黑话/概念：【${term}】${tag ? '（来源：' + tag + '）' : ''}。\n` +
      `按我的“就地打补丁、打完即走绝不乱扩复习”原则，请你只回答3件事（总字数控制在250字以内）：\n` +
      `1. 【大白话物理/地理过程】用“A→B→C”讲清它是怎么发生的；\n` +
      `2. 【材料触发信号】卷子题干或图里出现什么特征词时，我脑子里该弹出它；\n` +
      `3. 【标答采分金句】给我1句能直接抄进高考综合题的标准因果得分句。`;
  }

  function buildUniversalReversePrompt() {
    const brickNames = Object.values(D.BRICKS).map((b, i) => `${i + 1}.${b.name}`).join('；');
    return `我是广东2027届零基础文科自学生，正在用“真题标答倒推法”学地理。接下来我会把一道【广东高考/模考地理真题（文字或图片）+ 标准答案】发给你。\n` +
      `请你当我的“上帝视角拆题官”，严格按以下4步帮我拆穿它，禁止长篇大论讲废话：\n` +
      `1. 【换汤不换药透视】一句话戳穿：这道题披着什么陌生外壳（汤），实际底层考的是什么老原理（药）？\n` +
      `2. 【标答↔材料逐句连线】把标准答案拆开，告诉我每一分是从材料哪几个字、图例哪个符号翻译过来的；\n` +
      `3. 【精准定位我的底砖库】从我网页的22块底砖清单里，挑出这道题对应的1~3块底砖（清单：${brickNames}），并告诉我如果没看懂是不是缺了某块初中理化/底图常识；\n` +
      `4. 【赋分制考场厚脸皮抢分】如果我在考场只剩3分钟且没见过这个词，怎么照着材料改写稳拿60%保底分？`;
  }

  function copyTextToClipboard(text, successMsg) {
    const msg = successMsg || '已复制专属指令！切去外部 AI 直接粘贴即可';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(() => showToast(msg)).catch(() => fallbackCopy(text, msg));
    } else {
      fallbackCopy(text, msg);
    }
  }

  function fallbackCopy(text, msg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
    showToast(msg);
  }

  // ==================== 渲染：顶部三格战情 & 提醒条 ====================
  function renderHUD() {
    const active = getActiveBricks();
    const greenCnt = active.filter(b => getBrickObj(b.id).st === 2).length;
    const yellowCnt = active.filter(b => getBrickObj(b.id).st === 1).length;
    document.getElementById('hudBricks').textContent = `${greenCnt}/${active.length}`;
    document.getElementById('hudBricksSub').textContent = yellowCnt > 0
      ? `真题验过 (另有${yellowCnt}黄待验)`
      : '核心底砖真题过关';

    let unlockedPts = 0;
    let totalPts = 0;
    D.MODULES.forEach(m => {
      m.points.forEach(p => {
        if (state.mode === 'core' && p.core === false) return;
        totalPts++;
        if (p.bricks.every(bid => getBrickObj(bid).st >= 1)) unlockedPts++;
      });
    });
    document.getElementById('hudPoints').textContent = `${unlockedPts}/${totalPts}`;

    const dueCnt = active.filter(b => isDueForReview(b.id)).length;
    const rootCnt = Object.keys(state.rootFlags).filter(k => state.rootFlags[k]).length;
    const alertEl = document.getElementById('hudAlerts');
    const alertLbl = document.getElementById('hudAlertsLbl');

    if (dueCnt > 0) {
      alertEl.textContent = `${dueCnt} 块`;
      alertEl.className = 'hud-num cyan';
      alertLbl.textContent = rootCnt > 0 ? `到期回测 (+${rootCnt}病根)` : '到期需保鲜回测';
    } else if (rootCnt > 0) {
      alertEl.textContent = `${rootCnt} 处`;
      alertEl.className = 'hud-num warn';
      alertLbl.textContent = '标红的初中病根';
    } else {
      alertEl.textContent = '0';
      alertEl.className = 'hud-num';
      alertLbl.textContent = '待回测 / 初中病根';
    }
  }

  function renderAlertStrips() {
    const wrap = document.getElementById('alertStrips');
    const strips = [];

    const touchedCount = Object.values(state.brickStatus).filter(o => o && o.st > 0).length;
    if (!state.onboardDismissed && touchedCount < 3) {
      strips.push(`
        <div class="alert-strip onboard-alert">
          <div>
            <strong>⚡ 第一天 3 分钟开机摸底</strong>
            <div class="muted">不管你是纯零基础，还是看过一点《15天速成》，花1分钟把听说过的标黄，指挥台立刻为你定制起点。</div>
          </div>
          <button class="strip-btn" onclick="App.openQuickCheckSheet()">去快筛</button>
        </div>
      `);
    }

    const flaggedRoots = Object.keys(state.rootFlags).filter(rid => state.rootFlags[rid] && D.ROOTS[rid]);
    if (flaggedRoots.length > 0) {
      const firstRoot = D.ROOTS[flaggedRoots[0]];
      strips.push(`
        <div class="alert-strip root-alert">
          <div>
            <strong>🌱 先花 3 分钟扫清初中病根 (${flaggedRoots.length})</strong>
            <div style="font-size:12px;margin-top:2px;">当前卡点：<strong>${esc(firstRoot.name)}</strong></div>
          </div>
          <button class="strip-btn" onclick="App.jumpToRootsFilter()">去扫盲</button>
        </div>
      `);
    }

    const dueBricks = getActiveBricks().filter(b => isDueForReview(b.id));
    if (dueBricks.length > 0) {
      strips.push(`
        <div class="alert-strip review-alert">
          <div>
            <strong>⏳ 保鲜期提醒：${dueBricks.length} 块绿砖该顺手回测了</strong>
            <div style="font-size:12px;margin-top:2px;">先测：<strong>${esc(dueBricks[0].name)}</strong>（花60秒防遗忘）</div>
          </div>
          <button class="strip-btn" onclick="App.openVerifySheet('${dueBricks[0].id}')">立即回测</button>
        </div>
      `);
    }

    wrap.innerHTML = strips.join('');
  }

  // ==================== 核心：唯一《此刻最优下一步》指挥台算法 ====================
  function computeRankedRecommendations() {
    const candidates = getActiveBricks().filter(b => getBrickObj(b.id).st < 2);
    const yellowTotal = candidates.filter(b => getBrickObj(b.id).st === 1).length;

    const scored = candidates.map(b => {
      const st = getBrickObj(b.id).st;
      const unmet = getUnmetPrereqs(b);
      const unlocked = unmet.length === 0;
      const links = getLinkedPoints(b.id).length;
      const tierPri = D.TIERS[b.tier] ? D.TIERS[b.tier].priority : 10;

      // 核心打分：已解锁绝对优先 + 四档标尺优先级 + (撬动考法数×广东卷权重)/耗时阻尼
      let score = (unlocked ? 1000 : 0) + tierPri * 8 + (links * b.weight * 3.5) / Math.sqrt(b.mins || 35);

      // 防假会节流阀：当手头积压了 >=2 块“刚听懂(黄灯)”还没用真题验货时，优先催促把黄砖验成绿砖！
      if (yellowTotal >= 2 && st === 1) {
        score += 180;
      } else if (yellowTotal < 2 && st === 0) {
        score += 25;
      }

      return { brick: b, st, unlocked, unmet, links, score };
    });

    scored.sort((a, b) => b.score - a.score);
    return { scored, yellowTotal };
  }

  function getCurrentBattlePhase() {
    const t0s = Object.values(D.BRICKS).filter(b => b.tier === 'T0');
    const t0Done = t0s.filter(b => getBrickObj(b.id).st === 2).length;
    if (t0Done < t0s.length) return `阶段1 · T0本钱 (${t0Done}/${t0s.length})`;

    const t1s = Object.values(D.BRICKS).filter(b => b.tier === 'T1');
    const t1Done = t1s.filter(b => getBrickObj(b.id).st === 2).length;
    if (t1Done < t1s.length) return `阶段2 · T1主力 (${t1Done}/${t1s.length})`;

    return `阶段3 · T2剥壳冲刺`;
  }

  function renderCommander() {
    const box = document.getElementById('commanderCard');
    const { scored, yellowTotal } = computeRankedRecommendations();
    const phaseText = getCurrentBattlePhase();

    if (scored.length === 0) {
      box.innerHTML = `
        <div class="cmd-eyebrow">
          <span class="cmd-kicker">🎯 上帝视角 · 全局通关</span>
          <span class="tag tag-green">主盘全绿</span>
        </div>
        <div class="cmd-hero-title">漂亮！当前主盘 21 块核心底砖已全部真题验过</div>
        <div class="cmd-why">你已经具备看穿广东卷 85%+ 基础与中档题底牌的能力。接下来只需按模块定时掐表刷近 4 年广东整卷，并在「真题补丁」随手记冷门词即可。</div>
        <div class="cmd-actions">
          <button class="btn-primary" onclick="App.switchTab('patch')">🩹 去真题补丁盒</button>
          <button class="btn-secondary" onclick="App.switchTab('sandbox')">💾 复制口令备份成果</button>
        </div>
      `;
      return;
    }

    const top = scored[0];
    const b = top.brick;
    const isVerifyPush = top.st === 1;
    const tierInfo = D.TIERS[b.tier];
    const runnerUps = scored.slice(1, 3);
    const pendingYellow = scored.find(item => item.st === 1 && item.brick.id !== b.id);

    const pendingYellowBar = pendingYellow ? `
      <div class="prereq-bar" style="margin:0 0 9px 0;justify-content:space-between;">
        <span>🟡 刚标黄待验：<strong>${esc(pendingYellow.brick.name)}</strong></span>
        <button class="prereq-link" onclick="App.openVerifySheet('${pendingYellow.brick.id}')">15秒自检点绿 ▸</button>
      </div>
    ` : '';

    const reasonText = isVerifyPush
      ? `你已标黄听懂机制${yellowTotal >= 2 ? `（手头攒了 ${yellowTotal} 块黄砖，严防假学会！）` : ''} · 现在拿 1 道广东真题微测或做 15 秒自检把它彻底点绿，可直接稳固 <strong>${top.links} 类高频考法</strong>。`
      : `${top.unlocked ? '前置已全部打通，零障碍直接啃' : '当前顺位最高'} · 约 <strong>${b.mins} 分钟</strong> · 一块砖同时打通 <strong>${top.links} 类跨模块考法</strong>（曾考：${esc(b.gdYears.slice(0, 3).join(' / '))}）。`;

    const primaryActionHTML = isVerifyPush
      ? `<button class="btn-primary" onclick="App.openVerifySheet('${b.id}')">🧪 15秒真题自检点绿</button>
         <button class="btn-secondary" onclick="App.openAISheet('${b.id}')">🤖 让AI出题考我</button>`
      : `<button class="btn-primary" onclick="App.openAISheet('${b.id}')">🤖 带去外部 AI 开学</button>
         <button class="btn-secondary" onclick="App.handleStatusTap('${b.id}')">🟡 学懂了·标黄灯</button>`;

    const runnerHTML = runnerUps.length ? `
      <div class="cmd-RunnerUps">
        <button class="runner-toggle" onclick="App.toggleDom('runnerList')">
          <span>想换换脑子？看备选第 2、3 划算顺位</span>
          <span>展开 ▾</span>
        </button>
        <div class="runner-list" id="runnerList">
          ${runnerUps.map((item, idx) => `
            <div class="runner-row">
              <div style="min-width:0;">
                <span class="tag tag-${item.brick.tier}" style="margin-right:4px;">#${idx + 2} ${D.TIERS[item.brick.tier].short}</span>
                <strong>${esc(item.brick.name)}</strong>
                <div class="muted">联动 ${item.links} 考法 · 约 ${item.brick.mins} 分钟</div>
              </div>
              <button class="ai-open-btn" style="flex-shrink:0;" onclick="App.jumpToBrick('${item.brick.id}')">定位</button>
            </div>
          `).join('')}
        </div>
      </div>
    ` : '';

    box.innerHTML = `
      ${pendingYellowBar}
      <div class="cmd-eyebrow">
        <span class="cmd-kicker">🎯 此刻最优下一步${isVerifyPush ? ' · 防假会' : ''}</span>
        <span class="cmd-phase">${esc(phaseText)}</span>
      </div>
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:4px;">
        <span class="tag tag-${b.tier}">${esc(tierInfo.short)}</span>
        <span class="tag tag-muted">${b.cat === 'human' ? '人文材料翻译' : (b.cat === 'tool' ? '全卷读图工具' : '自然因果机制')}</span>
        ${renderStatusPillHTML(b.id)}
      </div>
      <div class="cmd-hero-title">${esc(b.name)}</div>
      <div class="cmd-why">${reasonText}</div>
      <div class="cmd-bounds">
        <div class="bound-line"><span class="bound-ok">✅ 学到这就够：</span>${esc(b.enough)}</div>
        <div class="bound-line"><span class="bound-stop">⛔ 到此止步：</span>${esc(b.stop)}</div>
      </div>
      <div class="cmd-actions">
        ${primaryActionHTML}
      </div>
      ${runnerHTML}
    `;
  }

  // ==================== 渲染：单块核心底砖（第2层 + 第3层初中病根 + 反向推回） ====================
  function renderStatusPillHTML(brickId) {
    const o = getBrickObj(brickId);
    if (o.st === 2 && isDueForReview(brickId)) {
      return `<button class="st-pill st-due" onclick="event.stopPropagation();App.handleStatusTap('${brickId}')">⏳ 到期回测</button>`;
    }
    const cfg = [
      { cls: 'st-0', txt: '🔴 未啃' },
      { cls: 'st-1', txt: '🟡 刚听懂' },
      { cls: 'st-2', txt: '🟢 真题过关' }
    ];
    return `<button class="st-pill ${cfg[o.st].cls}" onclick="event.stopPropagation();App.handleStatusTap('${brickId}')">${cfg[o.st].txt}</button>`;
  }

  function renderBrickUnitHTML(b, prefix) {
    const uid = `${prefix}_${b.id}`;
    const unmet = getUnmetPrereqs(b);
    const linkedPoints = getLinkedPoints(b.id);
    const roots = (b.roots || []).map(rid => D.ROOTS[rid]).filter(Boolean);
    const flaggedRootCnt = roots.filter(r => state.rootFlags[r.id]).length;

    let prereqHTML = '';
    if (unmet.length > 0 && getBrickObj(b.id).st === 0) {
      prereqHTML = `
        <div class="prereq-bar">
          <span>🔒 防撞车提示 · 建议先点亮前置：</span>
          ${unmet.map(pid => `<button class="prereq-link" onclick="App.jumpToBrick('${pid}')">${esc(D.BRICKS[pid].name)}</button>`).join('')}
        </div>
      `;
    }

    const cluesHTML = (b.clues || []).map(c => `
      <div class="clue-row">
        <div class="clue-src">📄 材料出现：${esc(c.src)}</div>
        <div class="clue-dst">✍️ 译成标答：${esc(c.dst)}</div>
      </div>
    `).join('');

    const reverseHTML = linkedPoints.map(item => {
      const pReady = item.point.bricks.every(id => getBrickObj(id).st >= 1);
      const pGreen = item.point.bricks.every(id => getBrickObj(id).st === 2);
      const stTxt = pGreen ? '✅ 全绿打通' : (pReady ? '⚡ 可拆真题' : `差${item.point.bricks.filter(id => getBrickObj(id).st === 0).length}块底砖`);
      return `
        <div class="clue-row" style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <div>
            <strong>${esc(item.point.name)}</strong>
            <div class="muted">${esc(item.modTitle)}</div>
          </div>
          <button class="mini-toggle" style="flex-shrink:0;" onclick="App.jumpToPoint('${item.modId}','${item.point.id}')">${stTxt} ↗</button>
        </div>
      `;
    }).join('');

    const rootsHTML = roots.map(r => {
      const fl = !!state.rootFlags[r.id];
      return `
        <div class="root-row">
          <div style="min-width:0;">
            <strong>🌱 ${esc(r.name)}</strong>
            <div class="muted" style="margin-top:2px;">${esc(r.tip)}</div>
          </div>
          <div class="root-actions">
            <button class="flag-btn ${fl ? 'active' : ''}" onclick="App.toggleRootFlag('${r.id}')">${fl ? '🔴 待补中' : '+ 卡在这'}</button>
            <button class="mini-toggle" onclick="App.copyRootAI('${r.id}')">🤖 3分钟扫盲</button>
          </div>
        </div>
      `;
    }).join('');

    return `
      <div class="brick-unit" id="brick_${uid}" data-brick-id="${b.id}">
        <div class="brick-head">
          <div class="brick-title-wrap">
            <div class="brick-title">${esc(b.name)}</div>
            <div class="brick-tags">
              <span class="tag tag-${b.tier}">${esc(D.TIERS[b.tier].short)}</span>
              <span class="tag tag-muted">约 ${b.mins} 分钟</span>
              <span class="tag tag-brand">广东考频 ${b.weight}/10</span>
            </div>
          </div>
          ${renderStatusPillHTML(b.id)}
        </div>
        ${prereqHTML}
        <div class="brick-chain">⛓️ 底层骨架：${esc(b.chain)}</div>
        <div class="brick-limits">
          <div><span class="bound-ok">✅ 够用线：</span>${esc(b.enough)}</div>
          <div><span class="bound-stop">⛔ 止损线：</span>${esc(b.stop)}</div>
        </div>

        <div class="sub-drawers">
          <button class="mini-toggle" onclick="App.toggleDom('clues_${uid}')">📖 真题黑话翻译 (${(b.clues || []).length}) ▾</button>
          <button class="mini-toggle" onclick="App.toggleDom('rev_${uid}')">🔗 反向推回 ${linkedPoints.length} 个考题 ▾</button>
          ${roots.length ? `<button class="mini-toggle ${flaggedRootCnt ? 'has-flag' : ''}" onclick="App.toggleDom('roots_${uid}')">🧅 初中常识病根 (${roots.length}${flaggedRootCnt ? '·卡' + flaggedRootCnt : ''}) ▾</button>` : ''}
        </div>

        <div class="drawer-pane" id="clues_${uid}">
          <div style="font-weight:800;margin-bottom:4px;color:var(--brand);">广东真题「材料暗示 → 标答黑话」对照：</div>
          ${cluesHTML}
        </div>

        <div class="drawer-pane" id="rev_${uid}">
          <div style="font-weight:800;margin-bottom:4px;">点亮这块砖，可同时推回以下跨模块考法：</div>
          ${reverseHTML}
        </div>

        ${roots.length ? `
          <div class="drawer-pane" id="roots_${uid}">
            <div class="muted" style="margin-bottom:5px;color:var(--red);font-weight:600;">再往下挖一层（默认不占进度，真卡在哪块就点“+卡在这”）：</div>
            ${rootsHTML}
          </div>
        ` : ''}

        <div class="brick-foot">
          <span class="muted">真题锚点：${esc(b.gdYears.join(' · '))}</span>
          <button class="ai-open-btn" onclick="App.openAISheet('${b.id}')">🤖 带去问 AI (4种防超纲指令)</button>
        </div>
      </div>
    `;
  }

  // ==================== 渲染：双轨三层洋葱地图 ====================
  function renderTrackModules(trackName, containerId) {
    const mods = D.MODULES.filter(m => m.track === trackName);
    const el = document.getElementById(containerId);

    el.innerHTML = mods.map(m => {
      const visiblePoints = m.points.filter(p => state.mode === 'all' || p.core !== false);
      if (visiblePoints.length === 0) return '';

      const modBrickIds = [...new Set(visiblePoints.flatMap(p => p.bricks))];
      const greenCnt = modBrickIds.filter(id => getBrickObj(id).st === 2).length;
      const pct = modBrickIds.length ? Math.round((greenCnt / modBrickIds.length) * 100) : 0;
      const isOpen = !!state.openModules[m.id];

      const pointsHTML = visiblePoints.map(p => {
        const gCnt = p.bricks.filter(id => getBrickObj(id).st === 2).length;
        const yOrGCnt = p.bricks.filter(id => getBrickObj(id).st >= 1).length;
        const pOpen = !!state.openPoints[p.id];

        let stateBadge = `<span class="tag tag-${p.tier}">${esc(D.TIERS[p.tier].short)}</span>`;
        if (gCnt === p.bricks.length) {
          stateBadge = `<span class="tag tag-green">✅ 底砖全绿·已打通</span>`;
        } else if (yOrGCnt === p.bricks.length) {
          stateBadge = `<span class="tag tag-T1">⚡ 机制已齐·去拆真题</span>`;
        }

        return `
          <div class="point-item" id="pt_${p.id}">
            <div class="point-head">
              <div class="point-title">${esc(p.name)}</div>
              ${stateBadge}
            </div>
            <div class="point-case">📌 真题换汤实例：${esc(p.gdCase)}</div>
            <div class="point-decode">👁️ 一眼看穿套路：${esc(p.decode)}</div>
            <button class="peel-trigger" onclick="App.togglePoint('${p.id}')">
              <span>🧅 剥开第 2 层核心零件砖 (${gCnt}/${p.bricks.length} 绿)</span>
              <span>${pOpen ? '收起 ▲' : '往下挖 ▼'}</span>
            </button>
            <div class="onion-layer2 ${pOpen ? 'open' : ''}">
              ${p.bricks.map(bid => renderBrickUnitHTML(D.BRICKS[bid], p.id)).join('')}
            </div>
          </div>
        `;
      }).join('');

      return `
        <div class="mod-block ${isOpen ? 'open' : ''}" id="mod_${m.id}">
          <button class="mod-header" onclick="App.toggleModule('${m.id}')">
            <div class="mod-info">
              <div><span class="mod-num">M${m.order}</span><span class="mod-title">${esc(m.title)}</span></div>
              <div class="mod-sub">${esc(m.sub)}</div>
              <div class="prog-bar"><div class="prog-val" style="width:${pct}%"></div></div>
            </div>
            <div class="mod-right">
              <div class="mod-pct">${greenCnt}/${modBrickIds.length} 绿</div>
              <div class="mod-arrow">${isOpen ? '收起 ▲' : '展开 ▼'}</div>
            </div>
          </button>
          <div class="mod-points">${pointsHTML}</div>
        </div>
      `;
    }).join('');
  }

  // ==================== 渲染：Tab 2 全网共享底砖库 & 初中病根总表 ====================
  function renderBricksTab() {
    const el = document.getElementById('bricksLibContainer');
    const q = (state.brickQuery || '').trim().toLowerCase();

    if (state.brickFilter === 'roots') {
      let roots = Object.values(D.ROOTS);
      if (q) {
        roots = roots.filter(r => r.name.toLowerCase().includes(q) || r.tip.toLowerCase().includes(q));
      }
      roots.sort((a, b) => (state.rootFlags[b.id] ? 1 : 0) - (state.rootFlags[a.id] ? 1 : 0));
      el.innerHTML = `
        <div class="panel">
          <div class="panel-head">
            <h2 class="panel-title">🌱 第 3 层：初中与生活理化常识病根总表</h2>
            <span class="tag tag-brand">共 12 块兜底</span>
          </div>
          <div class="muted" style="margin-bottom:8px;">平时不用挨个背！拆题或学高中底砖觉得像听天书时，看一眼是不是这里某块初中直觉掉了链子，点“🤖 3分钟扫盲”拷给外部 AI 即可。</div>
          ${roots.map(r => {
            const fl = !!state.rootFlags[r.id];
            return `
              <div class="root-row" style="padding:10px 0;">
                <div style="min-width:0;">
                  <strong>${esc(r.name)}</strong>
                  <div class="muted" style="margin-top:3px;">${esc(r.tip)}</div>
                </div>
                <div class="root-actions">
                  <button class="flag-btn ${fl ? 'active' : ''}" onclick="App.toggleRootFlag('${r.id}')">${fl ? '🔴 待补中' : '+ 卡在这'}</button>
                  <button class="mini-toggle" onclick="App.copyRootAI('${r.id}')">🤖 3分钟扫盲</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      `;
      return;
    }

    let list = getActiveBricks();
    if (state.brickFilter === 'T0') list = list.filter(b => b.tier === 'T0');
    if (state.brickFilter === 'T1') list = list.filter(b => b.tier === 'T1');
    if (state.brickFilter === 'T2') list = list.filter(b => b.tier === 'T2');
    if (state.brickFilter === 'yellow') list = list.filter(b => getBrickObj(b.id).st === 1);
    if (state.brickFilter === 'due') list = list.filter(b => isDueForReview(b.id));
    if (state.brickFilter === 'todo') list = list.filter(b => getBrickObj(b.id).st < 2);

    if (q) {
      list = list.filter(b =>
        b.name.toLowerCase().includes(q) ||
        b.chain.toLowerCase().includes(q) ||
        b.enough.toLowerCase().includes(q) ||
        b.gdYears.join(' ').toLowerCase().includes(q)
      );
    }

    list.sort((a, b) => {
      const tpA = D.TIERS[a.tier].priority;
      const tpB = D.TIERS[b.tier].priority;
      if (tpB !== tpA) return tpB - tpA;
      return (getLinkedPoints(b.id).length * b.weight) - (getLinkedPoints(a.id).length * a.weight);
    });

    if (list.length === 0) {
      el.innerHTML = `<div class="panel muted" style="text-align:center;padding:24px 14px;">当前筛选条件下没有底砖记录 🎉</div>`;
      return;
    }

    el.innerHTML = list.map(b => renderBrickUnitHTML(b, 'lib')).join('');
  }

  // ==================== 渲染：Tab 3 真题补丁盒 ====================
  function renderPatchesTab() {
    const el = document.getElementById('patchListContainer');
    const list = state.patches || [];
    if (list.length === 0) {
      el.innerHTML = `<div class="muted" style="text-align:center;padding:18px 10px;">补丁盒还是空的，拆广东真题遇到陌生黑话随时记进来。</div>`;
      return;
    }
    el.innerHTML = list.map(p => `
      <div class="patch-card">
        <div class="patch-top">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span class="patch-term ${p.done ? 'done' : ''}">${esc(p.term)}</span>
              ${p.tag ? `<span class="tag tag-muted">${esc(p.tag)}</span>` : ''}
            </div>
          </div>
          <button class="st-pill ${p.done ? 'st-2' : 'st-0'}" onclick="App.togglePatchDone(${p.id})">${p.done ? '🟢 已吃透' : '🔴 待查清'}</button>
        </div>
        ${p.note ? `<div class="patch-note">💡 机制备忘：${esc(p.note)}</div>` : ''}
        <div class="brick-foot" style="margin-top:8px;padding-top:7px;">
          <button class="ai-open-btn" onclick="App.copyPatchAI(${p.id})">📋 复制 3 分钟打补丁指令</button>
          <button class="ghost-btn" style="padding:4px 9px;min-height:30px;" onclick="App.deletePatch(${p.id})">删除</button>
        </div>
      </div>
    `).join('');
  }

  // ==================== 渲染：Tab 4 考场沙盘 & 口令保险箱 ====================
  function renderSandboxTab() {
    const code = encodeSnapshotCode();
    const codeEl = document.getElementById('liveSaveCode');
    if (codeEl) codeEl.value = code;

    const statusBadge = document.getElementById('backupDirtyBadge');
    if (statusBadge) {
      if (state.unsavedChanges > 0) {
        statusBadge.className = 'tag tag-T0';
        statusBadge.textContent = `有 ${state.unsavedChanges} 处新改动未存微信`;
      } else {
        statusBadge.className = 'tag tag-green';
        statusBadge.textContent = state.lastBackupTs ? '最新进度已备份' : '随时一键生成口令';
      }
    }

    const moldsEl = document.getElementById('sandboxMolds');
    if (moldsEl && !moldsEl.dataset.rendered) {
      moldsEl.innerHTML = D.SANDBOX_MOLDS.map(m => `
        <div class="mold-item">
          <div class="mold-head">
            <span class="mold-title">${esc(m.title)}</span>
            <span class="tag tag-brand">${esc(m.badge)}</span>
          </div>
          <div class="muted" style="color:var(--ink-2);font-size:12.5px;">${esc(m.rule)}</div>
        </div>
      `).join('');
      moldsEl.dataset.rendered = '1';
    }
  }

  function updateVaultDot() {
    const dot = document.getElementById('vaultDot');
    if (dot) {
      dot.classList.toggle('show', (state.unsavedChanges || 0) >= 5);
    }
  }

  function renderAll() {
    renderHUD();
    renderAlertStrips();
    renderCommander();
    renderTrackModules('natural', 'trackNaturalWrap');
    renderTrackModules('human', 'trackHumanWrap');
    renderBricksTab();
    renderPatchesTab();
    renderSandboxTab();
    updateVaultDot();
  }

  // ==================== 底部抽屉 1：防假会验货 & 状态管理门禁 ====================
  function handleStatusTap(brickId) {
    const o = getBrickObj(brickId);
    if (o.st === 0) {
      // 红 -> 黄：一步顺滑点亮为“刚听懂(待真题验货)”
      state.brickStatus[brickId] = { st: 1, ts: 0, rev: 0 };
      state.onboardDismissed = true;
      saveState(true);
      renderAll();
      showToast('🟡 已标为刚听懂！下一步拿真题验货后再点绿，防假学会');
      return;
    }
    // 黄 -> 绿，或 绿/到期回测 -> 打开 15 秒灵魂自检门禁抽屉
    openVerifySheet(brickId);
  }

  function openVerifySheet(brickId) {
    const b = D.BRICKS[brickId];
    const o = getBrickObj(brickId);
    const due = isDueForReview(brickId);
    const daysLeft = getDaysLeftForReview(brickId);
    const nextRevStage = due ? (o.rev || 1) + 1 : Math.max(1, o.rev || 1);
    const nextDays = getReviewLimitDays(nextRevStage);

    let title = '🧪 防假会 · 15秒无提示真题自检';
    let subtitle = `准备把【${b.name}】升级为 🟢 真题过关`;
    if (due) {
      title = '⏳ 抗遗忘保鲜回测';
      subtitle = `【${b.name}】到了回测日，顺出来了直接续期 ${nextDays} 天！`;
    } else if (o.st === 2) {
      title = '🟢 已真题过关 · 状态管理';
      subtitle = `当前保鲜期还剩 ${daysLeft} 天（第 ${o.rev || 1} 轮）`;
    }

    const body = document.getElementById('sheetBody');
    body.innerHTML = `
      <div class="sheet-head">
        <div>
          <h3 class="sheet-title">${title}</h3>
          <div class="muted" style="margin-top:2px;">${esc(subtitle)}</div>
        </div>
        <button class="sheet-close" onclick="App.closeSheet()">✕</button>
      </div>

      <div class="verify-box">
        <div style="font-size:12px;font-weight:800;color:var(--brand);margin-bottom:5px;">先别看答案，在脑子里顺 10 秒钟：</div>
        <div style="font-size:13.5px;font-weight:700;line-height:1.5;">${esc(b.verifyQ.q)}</div>
        <button class="mini-toggle" style="margin-top:9px;width:100%;" onclick="App.toggleDom('verifyAnsBox')">👀 我想好了，点此核对采分要点 ▾</button>
        <div class="verify-ans" id="verifyAnsBox">
          ✅ 标答采分核对：${esc(b.verifyQ.a)}
        </div>
      </div>

      <div class="btn-stack">
        <button class="btn-primary" style="width:100%;" onclick="App.confirmBrickGreen('${b.id}', ${nextRevStage})">
          🟢 脑子里顺出来了！确认真题过关 (保鲜 ${nextDays} 天)
        </button>
        <button class="btn-secondary" style="width:100%;" onclick="App.copyBrickAI('${b.id}', 'quiz')">
          🤖 还不踏实，复制指令让外部 AI 出1道广东微材料考我
        </button>
        <div style="display:flex;gap:8px;">
          <button class="ghost-btn" style="flex:1;justify-content:center;" onclick="App.setBrickRawStatus('${b.id}', 1)">🟡 留黄灯继续磨</button>
          <button class="ghost-btn" style="flex:1;justify-content:center;color:var(--red);" onclick="App.setBrickRawStatus('${b.id}', 0)">🔴 退回未啃</button>
        </div>
      </div>
    `;
    document.getElementById('sheetBackdrop').classList.add('open');
  }

  function confirmBrickGreen(brickId, revStage) {
    const prevUnlocked = countFullyGreenPoints();
    state.brickStatus[brickId] = { st: 2, ts: Date.now(), rev: revStage || 1 };
    state.onboardDismissed = true;
    saveState(true);
    closeSheet();
    renderAll();
    const nowUnlocked = countFullyGreenPoints();
    const diff = nowUnlocked - prevUnlocked;
    if (diff > 0) {
      showToast(`🟢 真题过关！顺带彻底打通了 ${diff} 类广东高频考法！`);
    } else {
      showToast(`🟢 已点绿过关！系统将在 ${getReviewLimitDays(revStage)} 天后提醒你顺手回测`);
    }
  }

  function countFullyGreenPoints() {
    let cnt = 0;
    D.MODULES.forEach(m => m.points.forEach(p => {
      if (p.bricks.every(id => getBrickObj(id).st === 2)) cnt++;
    }));
    return cnt;
  }

  function setBrickRawStatus(brickId, st) {
    state.brickStatus[brickId] = { st, ts: st === 2 ? Date.now() : 0, rev: st === 2 ? 1 : 0 };
    saveState(true);
    closeSheet();
    renderAll();
    showToast(st === 1 ? '🟡 已标为刚听懂（待真题验货）' : '🔴 已退回未啃状态');
  }

  // ==================== 底部抽屉 2：外部 AI 4模防超纲指令舱 ====================
  function openAISheet(brickId) {
    const b = D.BRICKS[brickId];
    const body = document.getElementById('sheetBody');
    body.innerHTML = `
      <div class="sheet-head">
        <div>
          <h3 class="sheet-title">🤖 外部 AI 防超纲指令舱</h3>
          <div class="muted" style="margin-top:2px;">已自动嵌入你的广东2027零基础背景 +【${esc(b.name)}】止损红线</div>
        </div>
        <button class="sheet-close" onclick="App.closeSheet()">✕</button>
      </div>

      <button class="ai-option-card" onclick="App.copyBrickAI('${b.id}', 'learn')">
        <div class="ai-opt-title"><span>🍼 1. 零基础大白话破冰讲透</span><span>点此复制 📋</span></div>
        <div class="ai-opt-desc">强制从初中/生活直觉起手 → A→B→C 唯一因果链 → 3组广东真题材料黑话翻译，严禁掉书袋超纲。</div>
      </button>

      <button class="ai-option-card" onclick="App.copyBrickAI('${b.id}', 'quiz')">
        <div class="ai-opt-title"><span>🧪 2. 防假会 · 出1道广东风微情境考我</span><span>点此复制 📋</span></div>
        <div class="ai-opt-desc">模仿近年广东反套路真题，只给100字真实小材料不给答案，等你答完按踩点给分批改挑错。</div>
      </button>

      <button class="ai-option-card" onclick="App.copyBrickAI('${b.id}', 'dig')">
        <div class="ai-opt-title"><span>🧅 3. 真题卡壳 · 帮我连线标答挖病根</span><span>点此复制 📋</span></div>
        <div class="ai-opt-desc">复制后把做错的真题图/文和标答发给AI，让它逐句连线材料证据，并揪出你是不是漏了初中常识。</div>
      </button>

      <button class="ai-option-card" onclick="App.copyBrickAI('${b.id}', 'fast')">
        <div class="ai-opt-title"><span>⚡ 4. 睡前/考前 60 秒快问快答保鲜</span><span>点此复制 📋</span></div>
        <div class="ai-opt-desc">连发3道一句话材料翻译或常见陷阱快筛题，1分钟快速检验记忆有没有生锈。</div>
      </button>
    `;
    document.getElementById('sheetBackdrop').classList.add('open');
  }

  function copyBrickAI(brickId, mode) {
    const prompt = buildBrickPrompt(brickId, mode);
    closeSheet();
    copyTextToClipboard(prompt, '📋 防超纲指令已复制！去豆包/Kimi/DeepSeek直接粘贴');
  }

  // ==================== 底部抽屉 3：第一天 3 分钟摸底快筛 ====================
  function openQuickCheckSheet() {
    const list = getActiveBricks();
    const body = document.getElementById('sheetBody');
    body.innerHTML = `
      <div class="sheet-head">
        <div>
          <h3 class="sheet-title">⚡ 3 分钟开机摸底快筛</h3>
          <div class="muted" style="margin-top:2px;">纯零基础可直接关掉从第1块学起；若看过《15天速成》，把有点印象的标成 🟡 刚听懂：</div>
        </div>
        <button class="sheet-close" onclick="App.dismissOnboardAndClose()">✕</button>
      </div>
      <div style="max-height:56vh;overflow-y:auto;padding-right:2px;" id="quickCheckList">
        ${renderQuickCheckRowsHTML(list)}
      </div>
      <div style="margin-top:12px;">
        <button class="btn-primary" style="width:100%;" onclick="App.dismissOnboardAndClose()">✅ 摸底完成，让上帝视角帮我排最优下一步</button>
      </div>
    `;
    document.getElementById('sheetBackdrop').classList.add('open');
  }

  function renderQuickCheckRowsHTML(list) {
    return list.map(b => {
      const st = getBrickObj(b.id).st;
      return `
        <div class="quick-check-row">
          <div style="min-width:0;">
            <span class="tag tag-${b.tier}" style="margin-right:4px;">${b.tier}</span>
            <strong style="font-size:13px;">${esc(b.name)}</strong>
          </div>
          <button class="st-pill st-${st}" onclick="App.cycleQuickCheck('${b.id}')">
            ${st === 0 ? '🔴 零基础' : (st === 1 ? '🟡 懂大概' : '🟢 真题稳')}
          </button>
        </div>
      `;
    }).join('');
  }

  function cycleQuickCheck(brickId) {
    const cur = getBrickObj(brickId).st;
    const next = (cur + 1) % 3;
    state.brickStatus[brickId] = { st: next, ts: next === 2 ? Date.now() : 0, rev: next === 2 ? 1 : 0 };
    saveState(true);
    const box = document.getElementById('quickCheckList');
    if (box) box.innerHTML = renderQuickCheckRowsHTML(getActiveBricks());
    renderAll();
  }

  function dismissOnboardAndClose() {
    state.onboardDismissed = true;
    saveState(false);
    closeSheet();
    renderAll();
  }

  // ==================== 底部抽屉 4：检测到书签链接带存档恢复确认 ====================
  function openUrlRestoreSheet(snap) {
    const body = document.getElementById('sheetBody');
    body.innerHTML = `
      <div class="sheet-head">
        <div>
          <h3 class="sheet-title">💾 检测到专属链接里的进度存档</h3>
          <div class="muted" style="margin-top:2px;">包含 ${snap.summary.greenCnt} 块绿灯底砖、${snap.summary.yellowCnt} 块黄灯底砖、${snap.summary.patchCnt} 条真题补丁</div>
        </div>
        <button class="sheet-close" onclick="App.cancelUrlRestore()">✕</button>
      </div>
      <div class="muted" style="margin-bottom:14px;">是否用这份存档恢复到当前手机浏览器？</div>
      <div class="btn-stack">
        <button class="btn-primary" style="width:100%;" onclick="App.confirmUrlRestore()">✅ 立即满血恢复进度</button>
        <button class="ghost-btn" style="width:100%;justify-content:center;" onclick="App.cancelUrlRestore()">暂不恢复，保留当前手机状态</button>
      </div>
    `;
    document.getElementById('sheetBackdrop').classList.add('open');
  }

  function confirmUrlRestore() {
    if (pendingUrlSnapshot) {
      applyDecodedSnapshot(pendingUrlSnapshot);
      pendingUrlSnapshot = null;
    }
    if (history.replaceState) history.replaceState(null, '', window.location.pathname + window.location.search);
    closeSheet();
    showToast('✅ 已从专属书签链接满血恢复全部进度！');
  }

  function cancelUrlRestore() {
    pendingUrlSnapshot = null;
    if (history.replaceState) history.replaceState(null, '', window.location.pathname + window.location.search);
    closeSheet();
  }

  function closeSheet() {
    document.getElementById('sheetBackdrop').classList.remove('open');
  }

  // ==================== 跨层定位与交互动作 ====================
  function jumpToBrick(brickId) {
    switchTab('bricks');
    state.brickFilter = 'all';
    state.brickQuery = '';
    const searchInp = document.getElementById('brickSearchInput');
    if (searchInp) searchInp.value = '';
    syncBrickFilterPills('all');
    renderBricksTab();

    setTimeout(() => {
      const target = document.getElementById(`brick_lib_${brickId}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('highlight-pulse');
        setTimeout(() => target.classList.remove('highlight-pulse'), 1800);
      }
    }, 60);
  }

  function jumpToPoint(modId, pointId) {
    state.openModules[modId] = true;
    state.openPoints[pointId] = true;
    saveState(false);
    switchTab('map');
    renderAll();
    setTimeout(() => {
      const el = document.getElementById(`pt_${pointId}`);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }

  function jumpToRootsFilter() {
    switchTab('bricks');
    state.brickFilter = 'roots';
    syncBrickFilterPills('roots');
    renderBricksTab();
  }

  function jumpFromHudAlerts() {
    const dueBricks = getActiveBricks().filter(b => isDueForReview(b.id));
    if (dueBricks.length > 0) {
      switchTab('bricks');
      state.brickFilter = 'due';
      syncBrickFilterPills('due');
      renderBricksTab();
      return;
    }
    jumpToRootsFilter();
  }

  function syncBrickFilterPills(filterVal) {
    document.querySelectorAll('#brickFilterBar .filter-pill').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.filter === filterVal);
    });
  }

  function toggleRootFlag(rootId) {
    state.rootFlags[rootId] = !state.rootFlags[rootId];
    saveState(true);
    renderAll();
    showToast(state.rootFlags[rootId] ? '🔴 已标为初中病根卡点，顶部随时提醒扫盲' : '✅ 已解除该病根卡点');
  }

  function copyRootAI(rootId) {
    copyTextToClipboard(buildRootPrompt(rootId), '📋 3分钟初中病根扫盲指令已复制！');
  }

  // ==================== 真题补丁盒操作 ====================
  function addPatch() {
    const termInp = document.getElementById('patchTermInput');
    const noteInp = document.getElementById('patchNoteInput');
    const term = (termInp.value || '').trim();
    const note = (noteInp.value || '').trim();
    if (!term) {
      showToast('先输入在真题里遇到的陌生黑话词条');
      return;
    }
    state.patches.unshift({
      id: Date.now(),
      term,
      tag: '真题实战补丁',
      note,
      done: false
    });
    termInp.value = '';
    noteInp.value = '';
    saveState(true);
    renderPatchesTab();
    renderSandboxTab();
    showToast('🩹 已记入补丁盒！可一键复制3分钟打补丁指令');
  }

  function togglePatchDone(id) {
    const item = (state.patches || []).find(p => p.id === id);
    if (!item) return;
    item.done = !item.done;
    saveState(true);
    renderPatchesTab();
    renderSandboxTab();
  }

  function deletePatch(id) {
    state.patches = (state.patches || []).filter(p => p.id !== id);
    saveState(true);
    renderPatchesTab();
    renderSandboxTab();
    showToast('已移除该条补丁');
  }

  function copyPatchAI(id) {
    const item = (state.patches || []).find(p => p.id === id);
    if (!item) return;
    copyTextToClipboard(buildPatchPrompt(item.term, item.tag), '📋 3分钟打补丁指令已复制，问完即走不扩充！');
  }

  function copyUniversalReverseAI() {
    copyTextToClipboard(buildUniversalReversePrompt(), '📋 上帝视角拆真题标答指令已复制！去把真题和答案发给AI吧');
  }

  // ==================== 存档口令、书签链接与 JSON 导入导出 ====================
  function copySaveCodeForWechat() {
    const code = encodeSnapshotCode();
    const active = getActiveBricks();
    const gCnt = active.filter(b => getBrickObj(b.id).st === 2).length;
    const text = `【希的高考地理上帝视角 V1 存档口令 | ${new Date().toLocaleDateString('zh-CN')} | ${gCnt}/${active.length}绿】\n${code}`;
    state.unsavedChanges = 0;
    state.lastBackupTs = Date.now();
    saveState(false);
    renderSandboxTab();
    copyTextToClipboard(text, '✅ 存档口令已复制！快去粘贴到微信「文件传输助手」或备忘录防丢');
  }

  function copyBookmarkRestoreUrl() {
    const code = encodeSnapshotCode();
    const base = window.location.href.split('#')[0];
    const url = `${base}#save=${code}`;
    state.unsavedChanges = 0;
    state.lastBackupTs = Date.now();
    saveState(false);
    renderSandboxTab();
    copyTextToClipboard(url, '🔗 专属恢复链接已复制！发微信或存手机书签，点开即恢复');
  }

  function restoreFromCodeInput() {
    const inp = document.getElementById('restoreCodeInput');
    const raw = (inp.value || '').trim();
    if (!raw) {
      showToast('请先粘贴微信/备忘录里存的 XI1. 开头存档口令或链接');
      return;
    }
    try {
      const snap = decodeSnapshotCode(raw);
      if (!snap) {
        showToast('❌ 没识别到有效的 XI1. 存档口令，请检查是否复制完整');
        return;
      }
      applyDecodedSnapshot(snap);
      inp.value = '';
      showToast(`✅ 恢复成功！已找回 ${snap.summary.greenCnt} 块绿砖、${snap.summary.patchCnt} 条补丁`);
    } catch (e) {
      showToast('❌ 口令解析失败，请确认口令没有漏字');
    }
  }

  function exportJsonFile() {
    const payload = {
      app: '希的高考地理上帝视角',
      version: 'V1.0',
      exportedAt: new Date().toISOString(),
      state
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `希的高考地理上帝视角V1_存档_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    state.unsavedChanges = 0;
    state.lastBackupTs = Date.now();
    saveState(false);
    renderSandboxTab();
    showToast('⬇️ JSON 备份文件已下载');
  }

  function importJsonFile(ev) {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const parsed = JSON.parse(e.target.result);
        // 既兼容 V1 新版备份，也兼容旧概念版直接导出的 state 对象
        const incoming = parsed.state && parsed.state.brickStatus ? parsed.state : parsed;
        if (!incoming || typeof incoming !== 'object') throw new Error('bad');

        if (incoming.rescueFlag && !incoming.rootFlags) {
          // 旧概念版 JSON 文件自动转换
          localStorage.setItem(LEGACY_KEY, JSON.stringify(incoming));
          migrateFromLegacyIfNeeded();
        } else {
          state = { ...state, ...incoming, unsavedChanges: 0, lastBackupTs: Date.now() };
        }
        applyTheme();
        syncModeButtons();
        saveState(false);
        renderAll();
        showToast('✅ 备份文件进度已完整恢复！');
      } catch (err) {
        showToast('❌ 文件格式无法识别，请确认是本网页导出的 .json 备份');
      }
      ev.target.value = '';
    };
    reader.readAsText(file);
  }

  function resetAllProgress() {
    if (!window.confirm('确定要清空所有红黄绿灯和自定义补丁重新开始吗？（建议先复制一次存档口令留底）')) return;
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_KEY);
    state.brickStatus = {};
    state.rootFlags = {};
    state.patches = JSON.parse(JSON.stringify(D.DEFAULT_PATCHES));
    state.onboardDismissed = false;
    state.unsavedChanges = 0;
    saveState(false);
    renderAll();
    showToast('已重置回初始零基础状态');
  }

  // ==================== 通用界面切换 ====================
  function switchTab(tabName) {
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(`tab-${tabName}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.nav-item').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function setMode(mode) {
    state.mode = mode;
    syncModeButtons();
    saveState(false);
    renderAll();
    showToast(mode === 'core' ? '🎯 已切回高性价比主盘（自动隐藏T3低性价比深坑）' : '🌐 已展开完整全图（含T3复杂几何止损区）');
  }

  function syncModeButtons() {
    const c = document.getElementById('btnModeCore');
    const a = document.getElementById('btnModeAll');
    if (c) c.classList.toggle('active', state.mode === 'core');
    if (a) a.classList.toggle('active', state.mode === 'all');
  }

  function toggleTheme() {
    state.theme = state.theme === 'dark' ? 'light' : 'dark';
    applyTheme();
    saveState(false);
  }

  function applyTheme() {
    document.documentElement.setAttribute('data-theme', state.theme);
    const btn = document.getElementById('themeSwitchBtn');
    if (btn) btn.textContent = state.theme === 'dark' ? '☀️暖纸' : '🌙夜航';
  }

  function toggleModule(modId) {
    state.openModules[modId] = !state.openModules[modId];
    saveState(false);
    renderTrackModules('natural', 'trackNaturalWrap');
    renderTrackModules('human', 'trackHumanWrap');
  }

  function togglePoint(ptId) {
    state.openPoints[ptId] = !state.openPoints[ptId];
    saveState(false);
    renderTrackModules('natural', 'trackNaturalWrap');
    renderTrackModules('human', 'trackHumanWrap');
  }

  function toggleDom(domId) {
    const el = document.getElementById(domId);
    if (el) el.classList.toggle('open');
  }

  function setBrickFilter(f) {
    state.brickFilter = f;
    syncBrickFilterPills(f);
    renderBricksTab();
  }

  function onBrickSearch(val) {
    state.brickQuery = val;
    renderBricksTab();
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = document.getElementById('toastBox');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2500);
  }

  // 暴露全局命名空间供内联事件调用
  window.App = {
    switchTab,
    setMode,
    toggleTheme,
    toggleModule,
    togglePoint,
    toggleDom,
    handleStatusTap,
    openVerifySheet,
    confirmBrickGreen,
    setBrickRawStatus,
    openAISheet,
    copyBrickAI,
    openQuickCheckSheet,
    cycleQuickCheck,
    dismissOnboardAndClose,
    confirmUrlRestore,
    cancelUrlRestore,
    closeSheet,
    jumpToBrick,
    jumpToPoint,
    jumpToRootsFilter,
    jumpFromHudAlerts,
    toggleRootFlag,
    copyRootAI,
    setBrickFilter,
    onBrickSearch,
    addPatch,
    togglePatchDone,
    deletePatch,
    copyPatchAI,
    copyUniversalReverseAI,
    copySaveCodeForWechat,
    copyBookmarkRestoreUrl,
    restoreFromCodeInput,
    exportJsonFile,
    importJsonFile,
    resetAllProgress
  };

  document.addEventListener('DOMContentLoaded', () => {
    loadState();
    syncModeButtons();
    renderAll();
  });
})();
