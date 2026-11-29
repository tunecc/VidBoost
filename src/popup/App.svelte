<script lang="ts">
  import { onMount, onDestroy } from "svelte";
  import { fade, fly, slide } from "svelte/transition";
  import { quintOut } from "svelte/easing";
  import { i18n, type I18nKey, type I18nLang } from "../lib/i18n";
  import H5Settings from "./H5Settings.svelte";
  import AutoPauseSettings from "./AutoPauseSettings.svelte";
  import CdnSettings from "./CdnSettings.svelte";
  import {
    cloneYTSubtitleConfig,
    getSettings,
    setSettings,
    BILIBILI_THREAD_RIPPER_REGIONS,
    DEFAULT_SETTINGS,
    POPUP_SETTINGS_KEYS,
    type Settings,
    type BilibiliThreadRipperConfig,
    type BilibiliNoP2pConfig,
    type BilibiliSubtitleTargetMode,
    type YTSubtitleConfig,
    type YTSubtitleEffect,
    type YTSubtitleEffectType,
    type YTSubtitleStyle,
    type YTMemberBlockMode,
  } from "../lib/settings";
  import {
    BILIBILI_QUALITY_OPTIONS,
  } from "../lib/bilibiliQuality";
  import SectionCard from "../components/SectionCard.svelte";
  import ToggleItem from "../components/ToggleItem.svelte";
  import AccordionItem from "../components/AccordionItem.svelte";
  import { CDN_NODES, type CdnNode } from "../lib/bilibiliCdnData";
  import {
    hasBilibiliUploaderInfo,
    lookupBilibiliUploader,
    type BilibiliUploaderInfo,
    type BilibiliUploaderLookupResponse,
  } from "../lib/bilibiliUploaderLookup";
  import {
    sanitizeBilibiliCdnSpeedTestOptions,
    type BilibiliCdnSpeedTestOptions,
  } from "../features/bilibili/bilibiliCdn.shared";
  import {
    getManifestVersion,
    hasStorageApi,
    storageLocalGet,
    storageLocalRemove,
    tabsQuery,
    tabsSendMessage,
  } from "../lib/webext";
  import {
    SUBTITLE_FONT_FILE_ACCEPT,
    canUseSubtitleFontAssetStore,
    createSubtitleFontAssetFromFile,
    deleteSubtitleFontAsset,
    ensureSubtitleFontAssetCapabilities,
    listSubtitleFontAssetSummaries,
    putSubtitleFontAsset,
    type SubtitleFontAssetCapabilities,
    type SubtitleFontAssetSummary,
  } from "../lib/subtitleFontAssets";

  const manifestVersion = getManifestVersion("0.0.0");
  const GITHUB_REPO_URL = "https://github.com/tunecc/VidBoost";
  const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`;

  // -- State --
  let loaded = false;

  let globalEnabled = DEFAULT_SETTINGS.enabled;
  let h5Enabled = DEFAULT_SETTINGS.h5_enabled;
  let statsSpeedConverter = DEFAULT_SETTINGS.stats_speed_converter;
  let autoPauseEnabled = DEFAULT_SETTINGS.ap_enabled;

  // New Config for YouTube Optimizer
  let ytBlockNative = DEFAULT_SETTINGS.yt_config.blockNativeSeek ?? true;
  let ytAlwaysUseOriginalAudio =
    DEFAULT_SETTINGS.yt_config.alwaysUseOriginalAudio ?? false;
  let ytShowCdnCountry = DEFAULT_SETTINGS.yt_config.showCdnCountry ?? false;
  let ytBottomProgressEnabled =
    DEFAULT_SETTINGS.yt_config.showBottomProgress ?? false;
  let ytBottomProgressHeight =
    DEFAULT_SETTINGS.yt_config.bottomProgressHeight ?? 2;
  let ytBottomProgressOpen = false;
  let ytSubtitleConfig: YTSubtitleConfig = cloneYTSubtitleConfig(
    DEFAULT_SETTINGS.yt_subtitle,
  );
  let ytSubtitleEnabled = ytSubtitleConfig.enabled;
  let ytSubtitleRememberOpen = false;
  let ytSubtitleOpen = false;
  let ytSubtitleStyleDisabled = !globalEnabled || !ytSubtitleEnabled;
  let ytSubtitleRememberEnabled = false;
  let ytSubtitleRememberMode: "global" | "channel" = "global";
  let ytSubtitleFontAssets: SubtitleFontAssetSummary[] = [];
  let ytSubtitleManagedImportedFontId = "";
  let ytSubtitleFontInputRef: HTMLInputElement | null = null;
  let ytSubtitleFontImporting = false;
  let ytSubtitleFontStatus = "";
  let ytSubtitleFontStatusTone: "neutral" | "success" | "error" = "neutral";
  const ytSubtitleFontStoreSupported = canUseSubtitleFontAssetStore();
  let ytSubtitleSelectedImportedFontAsset: SubtitleFontAssetSummary | null = null;
  let ytSubtitleCurrentFontCapabilities: SubtitleFontAssetCapabilities | null = null;

  const YT_SUBTITLE_EFFECT_TYPES: YTSubtitleEffectType[] = [
    "outline",
    "drop-shadow",
    "raised",
    "depressed",
  ];

  // Bilibili Config
  let bbSubtitleEnabled = DEFAULT_SETTINGS.bb_subtitle.enabled;
  let bbSubtitleTargetMode: BilibiliSubtitleTargetMode =
    DEFAULT_SETTINGS.bb_subtitle.targetMode;
  let bbSubtitleTargetsList: string[] = [...DEFAULT_SETTINGS.bb_subtitle.targets];
  let bbSubtitleDraftText = "";
  let bbSubtitleDraftInputRef: HTMLInputElement | null = null;
  let bbSubtitleOpen = false;
  let bbSubtitleTargetsTooltipOpen = false;
  let bbSubtitleAddCurrentPending = false;
  let bbSubtitleAddCurrentStatus = "";
  let bbSubtitleAddCurrentTone: "neutral" | "success" | "error" = "neutral";
  let bbSubtitleAddCurrentStatusTimer: number | null = null;
  let bbQualityEnabled = DEFAULT_SETTINGS.bb_quality.enabled;
  let bbQualityTargetsList: string[] = [...DEFAULT_SETTINGS.bb_quality.targets];
  let bbQualityDraftText = "";
  let bbQualityDraftInputRef: HTMLInputElement | null = null;
  let bbQualityOpen = false;
  let bbQualityTargetsTooltipOpen = false;
  let ytSubtitleFollowNativeTooltipOpen = false;
  let ytSubtitleCompatiblePluginTranslateTooltipOpen = false;
  let bbQualityAddCurrentPending = false;
  let bbQualityAddCurrentStatus = "";
  let bbQualityAddCurrentTone: "neutral" | "success" | "error" = "neutral";
  let bbQualityAddCurrentStatusTimer: number | null = null;
  let bbQualityTargetQn = DEFAULT_SETTINGS.bb_quality.targetQn;
  let bbQualityDefaultQn = DEFAULT_SETTINGS.bb_quality.defaultQn;
  let bbQualityBlockedQns: string[] = [...DEFAULT_SETTINGS.bb_quality.blockedQns];
  let bbBlockSpace = DEFAULT_SETTINGS.bb_block_space;

  // Bilibili Bottom Progress Config
  let bbBottomProgressEnabled =
    DEFAULT_SETTINGS.bb_config.showBottomProgress ?? false;
  let bbBottomProgressHeight =
    DEFAULT_SETTINGS.bb_config.bottomProgressHeight ?? 2;
  let bbBottomProgressOpen = false;

  // YouTube Member Block Config
  let ytMemberBlock = DEFAULT_SETTINGS.yt_member_block;
  let ytMemberBlockMode: YTMemberBlockMode =
    DEFAULT_SETTINGS.yt_member_block_mode;
  let ytMemberBlocklist: string[] = [...DEFAULT_SETTINGS.yt_member_blocklist];
  let newBlockItem = "";
  let ytMemberAllowlist: string[] = [...DEFAULT_SETTINGS.yt_member_allowlist];
  let newAllowItem = "";
  let ytMemberOpen = false;

  // Tag editing state
  let editingTag: { mode: "block" | "allow"; index: number } | null = null;
  let editingValue = "";
  let tagInputRef: HTMLInputElement | null = null;

  // Bilibili CDN Config
  let bbCdnEnabled = DEFAULT_SETTINGS.bb_cdn.enabled;
  let bbCdnNode = DEFAULT_SETTINGS.bb_cdn.node;
  let bbCdnBangumi = DEFAULT_SETTINGS.bb_cdn.bangumiMode;
  let bbCdnOpen = false;
  let bbThreadRipperOpen = false;
  let bbCdnSpeedResults: Record<string, { speed: string; error: boolean }> = {};
  let bbCdnTesting = false;
  let bbCdnTestIncludeOverseas =
    DEFAULT_SETTINGS.bb_cdn_test.includeOverseas;
  let bbCdnTestAutoSelectBest =
    DEFAULT_SETTINGS.bb_cdn_test.autoSelectBest;
  let bbCdnTestSortBySpeed = DEFAULT_SETTINGS.bb_cdn_test.sortBySpeed;
  let bbCdnTestSampleSizeMiB = DEFAULT_SETTINGS.bb_cdn_test.sampleSizeMiB;
  let bbCdnTestTimeoutSeconds = DEFAULT_SETTINGS.bb_cdn_test.timeoutSeconds;
  let bbCdnSpeedTestRunId = 0;

  // Bilibili Thread Ripper / No P2P Config (mutually exclusive with bb_cdn)
  let bbThreadRipper: BilibiliThreadRipperConfig = {
    enabled: DEFAULT_SETTINGS.bb_thread_ripper.enabled,
    region: DEFAULT_SETTINGS.bb_thread_ripper.region,
  };
  let bbNoP2p: BilibiliNoP2pConfig = {
    enabled: DEFAULT_SETTINGS.bb_no_p2p.enabled,
  };

  const BB_CDN_SPEED_RESULT_KEY = "bb_cdn_speed_results";

  function getBilibiliSpeedTestNodes(): CdnNode[] {
    return CDN_NODES.filter(
      (node) => bbCdnTestIncludeOverseas || !node.overseas,
    );
  }

  function getBilibiliSpeedTestOptions(): BilibiliCdnSpeedTestOptions {
    return sanitizeBilibiliCdnSpeedTestOptions({
      sampleSizeMiB: bbCdnTestSampleSizeMiB,
      timeoutSeconds: bbCdnTestTimeoutSeconds,
    });
  }

  function normalizeBilibiliTargetSeparators(input: string): string {
    return input
      .replace(/\r\n?/g, "\n")
      .replace(/[｜￨]/g, "|")
      .replace(/[，、]/g, ",");
  }

  function normalizeBilibiliTargetEntry(input: string): string {
    const normalized = normalizeBilibiliTargetSeparators(input).trim();
    if (!normalized) return "";

    const [rawBase, ...rawNotes] = normalized.split("|");
    const base = rawBase?.trim() ?? "";
    if (!base) return "";

    const note = rawNotes.join("|").trim();
    return note ? `${base} | ${note}` : base;
  }

  function parseBilibiliTargets(input: string): string[] {
    return [...new Set(
      normalizeBilibiliTargetSeparators(input)
        .split(/[\n,]+/)
        .map((item) => normalizeBilibiliTargetEntry(item))
        .filter((item) => item.length > 0),
    )];
  }

  function normalizeBilibiliTargetKey(input: string): string {
    const trimmed = normalizeBilibiliTargetEntry(input)
      .split("|", 1)[0]?.trim() ?? input.trim();
    if (!trimmed) return "";

    const midMatch = trimmed.match(/space\.bilibili\.com\/(\d+)/i);
    if (midMatch?.[1]) return midMatch[1];
    if (/^\d+$/.test(trimmed)) return trimmed;

    return trimmed
      .replace(/^@/, "")
      .replace(/^https?:\/\/(space\.)?bilibili\.com\//i, "")
      .replace(/^space\.bilibili\.com\//i, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  }

  async function requestCurrentBilibiliUploader(): Promise<{
    uploader: BilibiliUploaderInfo | null;
    reason?: "unsupported-page" | "not-ready";
  }> {
    const tabs = await tabsQuery({
      active: true,
      currentWindow: true,
    });
    const tabId = tabs[0]?.id;
    if (!tabId) return { uploader: null, reason: "unsupported-page" };

    // The content script may still be waiting for the uploader DOM (or for the
    // view API fallback). Retry a few times so a single click always works.
    return lookupBilibiliUploader((message) =>
      tabsSendMessage<BilibiliUploaderLookupResponse>(tabId, message),
    );
  }

  function buildBilibiliTargetValueFromUploader(
    uploader: { uid?: string | null; name?: string | null; profileUrl?: string | null } | null | undefined,
  ) {
    if (!uploader?.uid && !uploader?.name && !uploader?.profileUrl) {
      return "";
    }

    const baseValue =
      uploader.uid?.trim() ||
      uploader.profileUrl?.trim() ||
      uploader.name?.trim() ||
      "";
    const note = uploader.name?.trim().replace(/\s+/g, " ").replace(/\|/g, "/") || "";
    return normalizeBilibiliTargetEntry(baseValue
      ? note && note !== baseValue
        ? `${baseValue} | ${note}`
        : baseValue
      : "");
  }

  async function addCurrentBilibiliUploaderToAllowlist() {
    if (bbSubtitleAddCurrentPending) {
      return;
    }

    bbSubtitleAddCurrentPending = true;
    showBilibiliSubtitleStatus("", "neutral", 0);

    try {
      const { uploader, reason } = await requestCurrentBilibiliUploader();

      if (!hasBilibiliUploaderInfo(uploader)) {
        showBilibiliSubtitleStatus(
          reason === "unsupported-page"
            ? t("bb_subtitle_add_current_not_video")
            : t("bb_subtitle_add_current_not_ready"),
          "error",
        );
        return;
      }

      const nextValue = buildBilibiliTargetValueFromUploader(uploader);
      if (!nextValue) {
        showBilibiliSubtitleStatus(t("bb_subtitle_add_current_failed"), "error");
        return;
      }

      const existingValues = bbSubtitleTargetsList;
      const existingKeySet = new Set(
        existingValues.map((item) => normalizeBilibiliTargetKey(item)),
      );
      const nextKey = normalizeBilibiliTargetKey(nextValue);

      if (!nextKey || existingKeySet.has(nextKey)) {
        showBilibiliSubtitleStatus(
          uploader.name
            ? `${t("bb_subtitle_add_current_exists")}: ${uploader.name}`
            : t("bb_subtitle_add_current_exists"),
          "neutral",
        );
        return;
      }

      bbSubtitleTargetsList = [...existingValues, nextValue];
      showBilibiliSubtitleStatus(
        uploader.name
          ? `${t("bb_subtitle_add_current_added")}: ${uploader.name}`
          : t("bb_subtitle_add_current_added"),
        "success",
      );
    } finally {
      bbSubtitleAddCurrentPending = false;
    }
  }

  function getBilibiliSubtitleStatusClass() {
    if (bbSubtitleAddCurrentTone === "success") {
      return "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-500/20 dark:text-emerald-300";
    }

    if (bbSubtitleAddCurrentTone === "error") {
      return "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/20 dark:text-rose-300";
    }

    return "border-black/5 bg-black/[0.03] text-gray-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/60";
  }

  function showBilibiliSubtitleStatus(
    message: string,
    tone: "neutral" | "success" | "error",
    autoHideMs = 2200,
  ) {
    bbSubtitleAddCurrentStatus = message;
    bbSubtitleAddCurrentTone = tone;

    if (bbSubtitleAddCurrentStatusTimer) {
      clearTimeout(bbSubtitleAddCurrentStatusTimer);
      bbSubtitleAddCurrentStatusTimer = null;
    }

    if (!message || autoHideMs <= 0) return;

    bbSubtitleAddCurrentStatusTimer = window.setTimeout(() => {
      bbSubtitleAddCurrentStatus = "";
      bbSubtitleAddCurrentStatusTimer = null;
    }, autoHideMs);
  }

  function appendBilibiliSubtitleTargets(values: string[]) {
    if (!values.length) return;

    const existingKeySet = new Set(
      bbSubtitleTargetsList.map((item) => normalizeBilibiliTargetKey(item)),
    );
    const nextItems: string[] = [];

    values.forEach((item) => {
      const normalized = normalizeBilibiliTargetKey(item);
      if (!normalized || existingKeySet.has(normalized)) return;
      existingKeySet.add(normalized);
      nextItems.push(item);
    });

    if (!nextItems.length) return;
    bbSubtitleTargetsList = [...bbSubtitleTargetsList, ...nextItems];
  }

  function commitBilibiliSubtitleDraft() {
    const parsed = parseBilibiliTargets(bbSubtitleDraftText);
    bbSubtitleDraftText = "";
    appendBilibiliSubtitleTargets(parsed);
  }

  function handleBilibiliSubtitleDraftKeyDown(event: KeyboardEvent) {
    if (event.isComposing) {
      return;
    }

    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commitBilibiliSubtitleDraft();
      return;
    }

    if (event.key === "Backspace" && bbSubtitleDraftText === "") {
      event.preventDefault();
      bbSubtitleTargetsList = bbSubtitleTargetsList.slice(0, -1);
    }
  }

  function handleBilibiliSubtitleDraftPaste(event: ClipboardEvent) {
    if (!event.clipboardData) return;

    const pastedText = event.clipboardData.getData("text").trim();
    if (!pastedText) return;

    const hasStructuredSeparators = /[\n,，、]/.test(pastedText);
    if (!hasStructuredSeparators && bbSubtitleDraftText.trim()) {
      return;
    }

    event.preventDefault();
    appendBilibiliSubtitleTargets(parseBilibiliTargets(pastedText));
    bbSubtitleDraftText = "";
  }

  function focusBilibiliSubtitleDraftInput() {
    if (!globalEnabled || !bbSubtitleEnabled) return;
    bbSubtitleDraftInputRef?.focus();
  }

  function removeBilibiliSubtitleTarget(target: string) {
    const targetKey = normalizeBilibiliTargetKey(target);
    if (!targetKey) return;

    bbSubtitleTargetsList = bbSubtitleTargetsList
      .filter((item) => normalizeBilibiliTargetKey(item) !== targetKey)
      .slice();
  }

  async function addCurrentBilibiliUploaderToQualityTargets() {
    if (bbQualityAddCurrentPending) {
      return;
    }

    bbQualityAddCurrentPending = true;
    showBilibiliQualityStatus("", "neutral", 0);

    try {
      const { uploader } = await requestCurrentBilibiliUploader();
      if (!hasBilibiliUploaderInfo(uploader)) {
        showBilibiliQualityStatus(t("bb_quality_add_current_failed"), "error");
        return;
      }

      const nextValue = buildBilibiliTargetValueFromUploader(uploader);
      if (!nextValue) {
        showBilibiliQualityStatus(t("bb_quality_add_current_failed"), "error");
        return;
      }

      const existingValues = bbQualityTargetsList;
      const existingKeySet = new Set(
        existingValues.map((item) => normalizeBilibiliTargetKey(item)),
      );
      const nextKey = normalizeBilibiliTargetKey(nextValue);

      if (!nextKey || existingKeySet.has(nextKey)) {
        showBilibiliQualityStatus(
          uploader.name
            ? `${t("bb_quality_add_current_exists")}: ${uploader.name}`
            : t("bb_quality_add_current_exists"),
          "neutral",
        );
        return;
      }

      bbQualityTargetsList = [...existingValues, nextValue];
      showBilibiliQualityStatus(
        uploader.name
          ? `${t("bb_quality_add_current_added")}: ${uploader.name}`
          : t("bb_quality_add_current_added"),
        "success",
      );
    } finally {
      bbQualityAddCurrentPending = false;
    }
  }

  function showBilibiliQualityStatus(
    message: string,
    tone: "neutral" | "success" | "error",
    autoHideMs = 2200,
  ) {
    bbQualityAddCurrentStatus = message;
    bbQualityAddCurrentTone = tone;

    if (bbQualityAddCurrentStatusTimer) {
      clearTimeout(bbQualityAddCurrentStatusTimer);
      bbQualityAddCurrentStatusTimer = null;
    }

    if (!message || autoHideMs <= 0) return;

    bbQualityAddCurrentStatusTimer = window.setTimeout(() => {
      bbQualityAddCurrentStatus = "";
      bbQualityAddCurrentStatusTimer = null;
    }, autoHideMs);
  }

  function getBilibiliQualityStatusClass() {
    if (bbQualityAddCurrentTone === "success") {
      return "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:border-emerald-400/20 dark:bg-emerald-500/20 dark:text-emerald-300";
    }

    if (bbQualityAddCurrentTone === "error") {
      return "border-rose-500/25 bg-rose-500/10 text-rose-700 dark:border-rose-400/20 dark:bg-rose-500/20 dark:text-rose-300";
    }

    return "border-black/5 bg-black/[0.03] text-gray-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/60";
  }

  function appendBilibiliQualityTargets(values: string[]) {
    if (!values.length) return;

    const existingKeySet = new Set(
      bbQualityTargetsList.map((item) => normalizeBilibiliTargetKey(item)),
    );
    const nextItems: string[] = [];

    values.forEach((item) => {
      const normalized = normalizeBilibiliTargetKey(item);
      if (!normalized || existingKeySet.has(normalized)) return;
      existingKeySet.add(normalized);
      nextItems.push(item);
    });

    if (!nextItems.length) return;
    bbQualityTargetsList = [...bbQualityTargetsList, ...nextItems];
  }

  function commitBilibiliQualityDraft() {
    const parsed = parseBilibiliTargets(bbQualityDraftText);
    bbQualityDraftText = "";
    appendBilibiliQualityTargets(parsed);
  }

  function handleBilibiliQualityDraftKeyDown(event: KeyboardEvent) {
    if (event.isComposing) {
      return;
    }

    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      commitBilibiliQualityDraft();
      return;
    }

    if (event.key === "Backspace" && bbQualityDraftText === "") {
      event.preventDefault();
      bbQualityTargetsList = bbQualityTargetsList.slice(0, -1);
    }
  }

  function handleBilibiliQualityDraftPaste(event: ClipboardEvent) {
    if (!event.clipboardData) return;

    const pastedText = event.clipboardData.getData("text").trim();
    if (!pastedText) return;

    const hasStructuredSeparators = /[\n,，、]/.test(pastedText);
    if (!hasStructuredSeparators && bbQualityDraftText.trim()) {
      return;
    }

    event.preventDefault();
    appendBilibiliQualityTargets(parseBilibiliTargets(pastedText));
    bbQualityDraftText = "";
  }

  function focusBilibiliQualityDraftInput() {
    if (!globalEnabled || !bbQualityEnabled) return;
    bbQualityDraftInputRef?.focus();
  }

  function removeBilibiliQualityTarget(target: string) {
    const targetKey = normalizeBilibiliTargetKey(target);
    if (!targetKey) return;

    bbQualityTargetsList = bbQualityTargetsList
      .filter((item) => normalizeBilibiliTargetKey(item) !== targetKey)
      .slice();
  }

  function toggleBilibiliBlockedQuality(qn: string) {
    if (!globalEnabled || !bbQualityEnabled) return;

    bbQualityBlockedQns = bbQualityBlockedQns.includes(qn)
      ? bbQualityBlockedQns.filter((item) => item !== qn)
      : [...bbQualityBlockedQns, qn];
  }

  function parseBilibiliSpeed(
    result?: { speed: string; error?: boolean },
  ): number | null {
    if (!result || result.error) return null;
    const value = Number.parseFloat(result.speed);
    return Number.isFinite(value) ? value : null;
  }

  function findFastestBilibiliNode(
    results: Record<string, { speed: string; error: boolean }>,
    testedNodes: CdnNode[],
  ): CdnNode | null {
    let bestNode: CdnNode | null = null;
    let bestSpeed = -1;

    testedNodes.forEach((node) => {
      const speed = parseBilibiliSpeed(results[node.id]);
      if (speed === null || speed <= bestSpeed) return;
      bestSpeed = speed;
      bestNode = node;
    });

    return bestNode;
  }

  function cleanupBilibiliSpeedTestResults() {
    void storageLocalRemove([BB_CDN_SPEED_RESULT_KEY]);
  }

  function finishBilibiliSpeedTest(
    runId: number,
    testedNodes: CdnNode[],
    results: Record<string, { speed: string; error: boolean }>,
  ) {
    if (runId !== bbCdnSpeedTestRunId) return;

    bbCdnTesting = false;
    bbCdnSpeedResults = { ...results };

    if (bbCdnTestAutoSelectBest) {
      const fastestNode = findFastestBilibiliNode(results, testedNodes);
      if (fastestNode) {
        bbCdnNode = fastestNode.host;
      }
    }

    cleanupBilibiliSpeedTestResults();
  }

  async function pollBilibiliSpeedTest(
    runId: number,
    testedNodes: CdnNode[],
    expectedCount: number,
  ) {
    if (runId !== bbCdnSpeedTestRunId || !bbCdnTesting || !hasStorageApi("local")) {
      return;
    }

    const expectedIds = new Set(testedNodes.map((node) => node.id));
    const res = await storageLocalGet<Record<string, unknown>>([BB_CDN_SPEED_RESULT_KEY]);
    if (runId !== bbCdnSpeedTestRunId || !bbCdnTesting) return;

    const storedResults =
      (res[BB_CDN_SPEED_RESULT_KEY] as Record<
        string,
        { speed: string; error: boolean }
      > | null) ?? null;

    if (storedResults) {
      const results = Object.fromEntries(
        Object.entries(storedResults).filter(([nodeId]) => expectedIds.has(nodeId)),
      ) as Record<string, { speed: string; error: boolean }>;

      bbCdnSpeedResults = { ...results };
      if (Object.keys(results).length >= expectedCount) {
        finishBilibiliSpeedTest(runId, testedNodes, results);
        return;
      }
    }

    window.setTimeout(
      () => void pollBilibiliSpeedTest(runId, testedNodes, expectedCount),
      800,
    );
  }

  async function startBilibiliSpeedTest() {
    if (bbCdnTesting) return;

    const testedNodes = getBilibiliSpeedTestNodes();
    const speedTestOptions = getBilibiliSpeedTestOptions();
    if (!testedNodes.length) return;

    bbCdnTesting = true;
    bbCdnSpeedResults = {};

    const runId = ++bbCdnSpeedTestRunId;

    if (!hasStorageApi("local")) {
      bbCdnTesting = false;
      return;
    }

    cleanupBilibiliSpeedTestResults();
    const tabs = await tabsQuery({ active: true, currentWindow: true });
    if (runId !== bbCdnSpeedTestRunId) return;

    const tabId = tabs[0]?.id;
    if (!tabId) {
      bbCdnTesting = false;
      return;
    }

    try {
      const response = await tabsSendMessage<{ started?: boolean }>(tabId, {
        type: "VB_CDN_SPEED_TEST",
        nodes: testedNodes.map((node) => ({ id: node.id, host: node.host })),
        options: speedTestOptions,
      });

      if (runId !== bbCdnSpeedTestRunId) return;
      if (!response?.started) {
        bbCdnTesting = false;
        return;
      }

      window.setTimeout(() => {
        void pollBilibiliSpeedTest(runId, testedNodes, testedNodes.length);
      }, 1500);
    } catch (error) {
      console.warn("Speed test failed: Content script not found on this tab.", error);
      bbCdnTesting = false;
    }
  }

  async function abortBilibiliSpeedTest() {
    bbCdnTesting = false;
    bbCdnSpeedTestRunId += 1;
    cleanupBilibiliSpeedTestResults();
    const tabs = await tabsQuery({ active: true, currentWindow: true });
    const tabId = tabs[0]?.id;
    if (!tabId) return;
    void tabsSendMessage(tabId, { type: "VB_CDN_ABORT_SPEED_TEST" }).catch(() => {});
  }

  function handleBilibiliCdnNodeUpdate(
    event: CustomEvent<{ bbCdnNode: string }>,
  ) {
    bbCdnNode = event.detail.bbCdnNode;
  }

  function toggleBilibiliThreadRipper() {
    if (!globalEnabled) return;
    const enabled = !bbThreadRipper.enabled;
    bbThreadRipper = { ...bbThreadRipper, enabled };
    // Thread Ripper is mutually exclusive with the CDN switcher.
    if (enabled && bbCdnEnabled) {
      bbCdnEnabled = false;
    }
  }

  function updateBilibiliThreadRipperRegion(region: string) {
    if (!globalEnabled) return;
    if (region !== "auto" && region !== "mainland" && region !== "overseas") {
      return;
    }
    bbThreadRipper = { ...bbThreadRipper, region };
  }

  function toggleBilibiliNoP2p() {
    if (!globalEnabled) return;
    const enabled = !bbNoP2p.enabled;
    bbNoP2p = { enabled };
    // No P2P is mutually exclusive with the CDN switcher.
    if (enabled && bbCdnEnabled) {
      bbCdnEnabled = false;
    }
  }

  function normalizeMemberTagList(items: string[]) {
    return [
      ...new Set(
        items
          .map((item) => item.trim())
          .filter((item) => item.length > 0),
      ),
    ];
  }

  function splitMemberTagInput(input: string) {
    return normalizeMemberTagList(input.split(/[\n,，;；|｜]+/));
  }

  function addTags(mode: "block" | "allow", input: string) {
    const items = splitMemberTagInput(input);
    if (!items.length) return;
    if (mode === "block") {
      ytMemberBlocklist = normalizeMemberTagList([...ytMemberBlocklist, ...items]);
      newBlockItem = "";
    } else {
      ytMemberAllowlist = normalizeMemberTagList([...ytMemberAllowlist, ...items]);
      newAllowItem = "";
    }
  }

  function handleTagKeyDown(e: KeyboardEvent, mode: "block" | "allow") {
    if (e.key === "Enter" || e.key === "," || e.key === "，") {
      e.preventDefault();
      const val = mode === "block" ? newBlockItem : newAllowItem;
      addTags(mode, val);
    } else if (e.key === "Backspace") {
      const val = mode === "block" ? newBlockItem : newAllowItem;
      if (val === "") {
        e.preventDefault();
        if (mode === "block" && ytMemberBlocklist.length > 0) {
          startEditingTag(
            "block",
            ytMemberBlocklist.length - 1,
            ytMemberBlocklist[ytMemberBlocklist.length - 1],
          );
        } else if (mode === "allow" && ytMemberAllowlist.length > 0) {
          startEditingTag(
            "allow",
            ytMemberAllowlist.length - 1,
            ytMemberAllowlist[ytMemberAllowlist.length - 1],
          );
        }
      }
    }
  }

  function removeTag(mode: "block" | "allow", index: number) {
    if (mode === "block") {
      ytMemberBlocklist = ytMemberBlocklist.filter((_, i) => i !== index);
    } else {
      ytMemberAllowlist = ytMemberAllowlist.filter((_, i) => i !== index);
    }
  }

  function handleTagPaste(e: ClipboardEvent, mode: "block" | "allow") {
    if (e.clipboardData) {
      const paste = e.clipboardData.getData("text");
      if (paste) {
        e.preventDefault();
        addTags(mode, paste);
      }
    }
  }

  function startEditingTag(
    mode: "block" | "allow",
    index: number,
    currentValue: string,
  ) {
    editingTag = { mode, index };
    editingValue = currentValue;
    setTimeout(() => {
      if (tagInputRef) {
        tagInputRef.focus();
        tagInputRef.select();
      }
    }, 10);
  }

  function finishEditingTag() {
    if (!editingTag) return;
    const trimmed = editingValue.trim();
    const { mode, index } = editingTag;

    if (!trimmed) {
      // If empty, remove the tag
      removeTag(mode, index);
    } else {
      // Update the tag
      if (mode === "block") {
        ytMemberBlocklist[index] = trimmed;
        ytMemberBlocklist = normalizeMemberTagList(ytMemberBlocklist);
      } else {
        ytMemberAllowlist[index] = trimmed;
        ytMemberAllowlist = normalizeMemberTagList(ytMemberAllowlist);
      }
    }
    editingTag = null;
    editingValue = "";
  }

  function cancelEditingTag() {
    editingTag = null;
    editingValue = "";
  }

  // Fast Pause Config
  let bndEnabled = DEFAULT_SETTINGS.bnd_enabled; // Bilibili
  let ytFastPause = DEFAULT_SETTINGS.yt_fast_pause; // YouTube
  let fastPauseMaster = DEFAULT_SETTINGS.fast_pause_master; // Master Switch (visual only, derived or controls both)
  let fastPauseOpen = false; // Inline accordion state

  // Settings
  let language: I18nLang = "auto";

  // Navigation
  let currentView = "main";

  // Accordion State (Independent)
  let sectionOpen = {
    general: DEFAULT_SETTINGS.ui_state.general ?? true,
    youtube: DEFAULT_SETTINGS.ui_state.youtube ?? true,
    bilibili: DEFAULT_SETTINGS.ui_state.bilibili ?? true,
  };

  let showLangMenu = false;
  const SAVE_DEBOUNCE_MS = 180;
  let saveTimer: number | null = null;
  let pendingSettings: Partial<Settings> | null = null;

  // Helper
  $: t = (key: I18nKey) => i18n(key, language);
  $: ytSubtitleStyleDisabled = !globalEnabled || !ytSubtitleEnabled;
  $: ytSubtitleRememberEnabled =
    ytSubtitleConfig.rememberNativeToggle === true;
  $: ytSubtitleRememberMode =
    ytSubtitleConfig.rememberNativeToggleByChannel === true
      ? "channel"
      : "global";
  $: ytSubtitleSelectedImportedFontAsset = getYtSubtitleCurrentImportedFontAsset(
    ytSubtitleConfig.style,
  );
  $: ytSubtitleCurrentFontCapabilities =
    ytSubtitleSelectedImportedFontAsset?.capabilities ?? null;

  function flushSettingsSave() {
    if (!pendingSettings || !hasStorageApi("local")) {
      return;
    }
    const payload = pendingSettings;
    pendingSettings = null;
    setSettings(payload);
  }

  function scheduleSettingsSave(values: Partial<Settings>) {
    pendingSettings = values;
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      flushSettingsSave();
    }, SAVE_DEBOUNCE_MS);
  }

  function clampNumber(value: number, min: number, max: number) {
    return Math.min(max, Math.max(min, value));
  }

  function readInputNumber(event: Event, fallback: number) {
    const nextValue = Number((event.currentTarget as HTMLInputElement | HTMLSelectElement)?.value);
    return Number.isFinite(nextValue) ? nextValue : fallback;
  }

  function readTextValue(event: Event) {
    return (event.currentTarget as HTMLInputElement | HTMLSelectElement | null)?.value ?? "";
  }

  function normalizeHexColor(value: string, fallback: string) {
    const trimmed = value.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
      return trimmed.toUpperCase();
    }
    if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
      const [, r = "0", g = "0", b = "0"] = trimmed;
      return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
    }
    return fallback;
  }

  function formatFileSize(size: number) {
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / (1024 * 1024)).toFixed(2)} MB`;
  }

  function getYtSubtitleCurrentImportedFontAsset(
    style: YTSubtitleStyle = ytSubtitleConfig.style,
  ) {
    if (style.fontFamilyPreset !== "imported" || !style.importedFontId) {
      return null;
    }

    return ytSubtitleFontAssets.find((asset) => asset.id === style.importedFontId) ?? null;
  }

  function resolveNextImportedFontId(preferredId = "") {
    if (preferredId && ytSubtitleFontAssets.some((asset) => asset.id === preferredId)) {
      return preferredId;
    }

    return ytSubtitleFontAssets[0]?.id ?? "";
  }

  function syncManagedImportedFontId(preferredId = "") {
    ytSubtitleManagedImportedFontId = resolveNextImportedFontId(
      preferredId || ytSubtitleManagedImportedFontId,
    );
  }

  function getYtSubtitleFontSelectValue(config: YTSubtitleConfig) {
    if (config.style.fontFamilyPreset === "imported" && config.style.importedFontId) {
      return `imported:${config.style.importedFontId}`;
    }

    if (config.style.fontFamilyPreset === "custom") {
      return "default";
    }

    return config.style.fontFamilyPreset;
  }

  async function loadYtSubtitleFontAssets() {
    if (!ytSubtitleFontStoreSupported) {
      ytSubtitleFontAssets = [];
      return;
    }

    try {
      let summaries = await listSubtitleFontAssetSummaries();
      const pendingCapabilityAssets = summaries.filter(
        (asset) => !asset.capabilities?.analysisVersion,
      );
      if (pendingCapabilityAssets.length > 0) {
        await Promise.all(
          pendingCapabilityAssets.map((asset) =>
            ensureSubtitleFontAssetCapabilities(asset.id).catch(() => null),
          ),
        );
        summaries = await listSubtitleFontAssetSummaries();
      }

      ytSubtitleFontAssets = summaries;
      syncManagedImportedFontId(ytSubtitleConfig.style.importedFontId);
      if (ytSubtitleConfig.style.fontFamilyPreset === "imported") {
        const nextFontId = resolveNextImportedFontId(
          ytSubtitleConfig.style.importedFontId,
        );
        if (!nextFontId) {
          updateYtSubtitleStyle({
            fontFamilyPreset: "default",
            importedFontId: "",
          });
        } else if (nextFontId !== ytSubtitleConfig.style.importedFontId) {
          updateYtSubtitleStyle({
            importedFontId: nextFontId,
          });
        }
      }
    } catch {
      ytSubtitleFontAssets = [];
      ytSubtitleFontStatus = t("yt_subtitle_font_storage_unavailable");
      ytSubtitleFontStatusTone = "error";
    }
  }

  function updateYtSubtitleConfig(patch: Partial<YTSubtitleConfig>) {
    ytSubtitleConfig = cloneYTSubtitleConfig({
      ...ytSubtitleConfig,
      enabled: ytSubtitleEnabled,
      ...patch,
    });
  }

  function updateYtSubtitleRememberEnabled(enabled: boolean) {
    updateYtSubtitleConfig({
      rememberNativeToggle: enabled,
      rememberNativeToggleByChannel: ytSubtitleConfig.rememberNativeToggleByChannel,
    });
  }

  function updateYtSubtitleRememberMode(value: string) {
    updateYtSubtitleConfig({
      rememberNativeToggle: true,
      rememberNativeToggleByChannel: value === "channel",
    });
  }

  function updateYtSubtitleStyle(patch: Partial<YTSubtitleStyle>) {
    updateYtSubtitleConfig({
      style: {
        ...ytSubtitleConfig.style,
        ...patch,
      },
    });
  }

  function updateYtSubtitleFontSelection(value: string) {
    if (value.startsWith("imported:")) {
      const importedFontId = value.slice("imported:".length).trim();
      syncManagedImportedFontId(importedFontId);
      updateYtSubtitleStyle({
        fontFamilyPreset: "imported",
        importedFontId,
      });
      return;
    }

    updateYtSubtitleStyle({
      fontFamilyPreset: value === "custom" ? "default" : value as YTSubtitleConfig["style"]["fontFamilyPreset"],
    });
  }

  function updateYtSubtitleManagedImportedFont(value: string) {
    const importedFontId = value.trim();
    ytSubtitleManagedImportedFontId = importedFontId;
    if (!importedFontId) return;

    updateYtSubtitleStyle({
      fontFamilyPreset: "imported",
      importedFontId,
    });
  }

  function createYtSubtitleEffect(type: YTSubtitleEffectType): YTSubtitleEffect {
    return {
      type,
      size: 2,
      strength: 70,
    };
  }

  function getYtSubtitleEffectTypeNameKey(effectType: YTSubtitleEffectType): I18nKey {
    switch (effectType) {
      case "drop-shadow":
        return "yt_subtitle_edge_drop_shadow";
      case "raised":
        return "yt_subtitle_edge_raised";
      case "depressed":
        return "yt_subtitle_edge_depressed";
      case "outline":
      default:
        return "yt_subtitle_edge_outline";
    }
  }

  function getYtSubtitleEffectSizeLabel(effectType: YTSubtitleEffectType): I18nKey {
    switch (effectType) {
      case "drop-shadow":
        return "yt_subtitle_drop_shadow_size";
      case "raised":
        return "yt_subtitle_raised_depth";
      case "depressed":
        return "yt_subtitle_depressed_depth";
      case "outline":
      default:
        return "yt_subtitle_outline_width";
    }
  }

  function getYtSubtitleEffectStrengthLabel(effectType: YTSubtitleEffectType): I18nKey {
    switch (effectType) {
      case "drop-shadow":
        return "yt_subtitle_drop_shadow_strength";
      case "outline":
        return "yt_subtitle_outline_strength";
      case "raised":
        return "yt_subtitle_raised_strength";
      case "depressed":
        return "yt_subtitle_depressed_strength";
      default:
        return "yt_subtitle_shadow_strength";
    }
  }

  function getUsedYtSubtitleEffectTypes(excludeIndex = -1): Set<YTSubtitleEffectType> {
    return new Set(
      ytSubtitleConfig.style.effects
        .filter((_, index) => index !== excludeIndex)
        .map((effect) => effect.type),
    );
  }

  function getAvailableYtSubtitleEffectTypes(currentIndex: number): YTSubtitleEffectType[] {
    const usedTypes = getUsedYtSubtitleEffectTypes(currentIndex);
    return YT_SUBTITLE_EFFECT_TYPES.filter((effectType) =>
      !usedTypes.has(effectType) || ytSubtitleConfig.style.effects[currentIndex]?.type === effectType
    );
  }

  function canAddYtSubtitleEffect() {
    return ytSubtitleConfig.style.effects.length < YT_SUBTITLE_EFFECT_TYPES.length;
  }

  function updateYtSubtitleEffect(index: number, patch: Partial<YTSubtitleEffect>) {
    updateYtSubtitleStyle({
      effects: ytSubtitleConfig.style.effects.map((effect, effectIndex) =>
        effectIndex === index ? { ...effect, ...patch } : effect
      ),
    });
  }

  function updateYtSubtitleEffectType(index: number, value: string) {
    const nextType = value as YTSubtitleEffectType;
    if (getUsedYtSubtitleEffectTypes(index).has(nextType)) return;
    updateYtSubtitleEffect(index, { type: nextType });
  }

  function addYtSubtitleEffect() {
    const usedTypes = getUsedYtSubtitleEffectTypes();
    const nextType = YT_SUBTITLE_EFFECT_TYPES.find((effectType) => !usedTypes.has(effectType));
    if (!nextType) return;

    updateYtSubtitleStyle({
      effects: [...ytSubtitleConfig.style.effects, createYtSubtitleEffect(nextType)],
    });
  }

  function removeYtSubtitleEffect(index: number) {
    updateYtSubtitleStyle({
      effects: ytSubtitleConfig.style.effects.filter((_, effectIndex) => effectIndex !== index),
    });
  }

  function formatSliderNumber(value: number): string {
    return Number.isInteger(value) ? `${value}` : value.toFixed(1);
  }

  function openYtSubtitleFontPicker() {
    ytSubtitleFontInputRef?.click();
  }

  async function handleYtSubtitleFontFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement | null;
    const file = input?.files?.[0] ?? null;
    if (input) {
      input.value = "";
    }
    if (!file) return;

    ytSubtitleFontImporting = true;
    ytSubtitleFontStatus = t("yt_subtitle_font_importing");
    ytSubtitleFontStatusTone = "neutral";

    try {
      const record = await createSubtitleFontAssetFromFile(file);
      const summary = await putSubtitleFontAsset(record);
      await loadYtSubtitleFontAssets();
      ytSubtitleManagedImportedFontId = summary.id;
      updateYtSubtitleStyle({
        fontFamilyPreset: "imported",
        importedFontId: summary.id,
      });
      ytSubtitleFontStatus = `${t("yt_subtitle_font_imported")}：${summary.displayName}`;
      ytSubtitleFontStatusTone = "success";
    } catch (error) {
      ytSubtitleFontStatus =
        error instanceof Error && error.message === "unsupported_font_file"
          ? t("yt_subtitle_font_invalid_file")
          : t("yt_subtitle_font_import_failed");
      ytSubtitleFontStatusTone = "error";
    } finally {
      ytSubtitleFontImporting = false;
    }
  }

  async function removeSelectedYtSubtitleFont() {
    const targetId = ytSubtitleManagedImportedFontId.trim();
    if (!targetId) return;

    try {
      await deleteSubtitleFontAsset(targetId);
      await loadYtSubtitleFontAssets();

      const nextFontId = resolveNextImportedFontId(targetId);
      if (nextFontId) {
        ytSubtitleManagedImportedFontId = nextFontId;
        if (
          ytSubtitleConfig.style.fontFamilyPreset === "imported" &&
          ytSubtitleConfig.style.importedFontId === targetId
        ) {
          updateYtSubtitleStyle({
            fontFamilyPreset: "imported",
            importedFontId: nextFontId,
          });
        }
      } else {
        ytSubtitleManagedImportedFontId = "";
        if (
          ytSubtitleConfig.style.fontFamilyPreset === "imported" &&
          ytSubtitleConfig.style.importedFontId === targetId
        ) {
          updateYtSubtitleStyle({
            fontFamilyPreset: "default",
            importedFontId: "",
          });
        }
      }

      ytSubtitleFontStatus = t("yt_subtitle_font_removed");
      ytSubtitleFontStatusTone = "neutral";
    } catch {
      ytSubtitleFontStatus = t("yt_subtitle_font_remove_failed");
      ytSubtitleFontStatusTone = "error";
    }
  }

  async function notifyPopupFocusOverride(active: boolean) {
    const tabs = await tabsQuery({ active: true, currentWindow: true });
    const tabId = tabs[0]?.id;
    if (!tabId) return;
    void tabsSendMessage(tabId, {
      type: "VB_POPUP_FOCUS_OVERRIDE",
      active,
    }).catch(() => {
      // Ignore tabs without content script injection.
    });
  }

  onMount(() => {
    void notifyPopupFocusOverride(true);
    getSettings([...POPUP_SETTINGS_KEYS]).then((res) => {
      globalEnabled = res.enabled;
      h5Enabled = res.h5_enabled;
      statsSpeedConverter = res.stats_speed_converter;
      autoPauseEnabled = res.ap_enabled;

      bndEnabled = res.bnd_enabled;
      ytFastPause = res.yt_fast_pause;
      fastPauseMaster = res.fast_pause_master;
      if (res.bb_subtitle) {
        bbSubtitleEnabled = res.bb_subtitle.enabled ?? false;
        bbSubtitleTargetMode = res.bb_subtitle.targetMode ?? "all";
        bbSubtitleTargetsList = Array.isArray(res.bb_subtitle.targets)
          ? [...res.bb_subtitle.targets]
          : [];
        bbSubtitleDraftText = "";
      }
      if (res.bb_quality) {
        bbQualityEnabled = res.bb_quality.enabled ?? false;
        bbQualityTargetsList = Array.isArray(res.bb_quality.targets)
          ? [...res.bb_quality.targets]
          : [];
        bbQualityTargetQn = res.bb_quality.targetQn ?? DEFAULT_SETTINGS.bb_quality.targetQn;
        bbQualityDefaultQn = res.bb_quality.defaultQn ?? DEFAULT_SETTINGS.bb_quality.defaultQn;
        bbQualityBlockedQns = Array.isArray(res.bb_quality.blockedQns)
          ? [...res.bb_quality.blockedQns]
          : [];
        bbQualityDraftText = "";
      }
      bbBlockSpace = res.bb_block_space;

      if (res.bb_config) {
        bbBottomProgressEnabled = res.bb_config.showBottomProgress ?? false;
        bbBottomProgressHeight = clampNumber(
          res.bb_config.bottomProgressHeight
            ?? (DEFAULT_SETTINGS.bb_config.bottomProgressHeight ?? 2),
          1,
          20,
        );
      }

      ytMemberBlock = res.yt_member_block;
      ytMemberBlockMode = res.yt_member_block_mode;
      ytMemberBlocklist = res.yt_member_blocklist;
      ytMemberAllowlist = res.yt_member_allowlist;

      if (res.bb_cdn) {
        bbCdnEnabled = res.bb_cdn.enabled ?? false;
        bbCdnNode = res.bb_cdn.node ?? "";
        bbCdnBangumi = res.bb_cdn.bangumiMode ?? false;
      }
      if (res.bb_cdn_test) {
        const speedTestOptions = sanitizeBilibiliCdnSpeedTestOptions({
          sampleSizeMiB: res.bb_cdn_test.sampleSizeMiB,
          timeoutSeconds: res.bb_cdn_test.timeoutSeconds,
        });
        bbCdnTestIncludeOverseas = res.bb_cdn_test.includeOverseas ?? true;
        bbCdnTestAutoSelectBest = res.bb_cdn_test.autoSelectBest ?? false;
        bbCdnTestSortBySpeed = res.bb_cdn_test.sortBySpeed ?? false;
        bbCdnTestSampleSizeMiB = speedTestOptions.sampleSizeMiB;
        bbCdnTestTimeoutSeconds = speedTestOptions.timeoutSeconds;
      }

      bbThreadRipper = {
        enabled: res.bb_thread_ripper?.enabled === true,
        region: BILIBILI_THREAD_RIPPER_REGIONS.includes(res.bb_thread_ripper?.region as never)
          ? res.bb_thread_ripper!.region
          : 'auto',
      };
      bbNoP2p = {
        enabled: res.bb_no_p2p?.enabled === true,
      };

      language = res.language || DEFAULT_SETTINGS.language;

      if (res.ui_state) {
        sectionOpen = { ...sectionOpen, ...res.ui_state };
      }

      if (res.yt_config) {
        ytBlockNative = res.yt_config.blockNativeSeek ?? true;
        ytAlwaysUseOriginalAudio =
          res.yt_config.alwaysUseOriginalAudio ?? false;
        ytShowCdnCountry = res.yt_config.showCdnCountry ?? false;
        ytBottomProgressEnabled = res.yt_config.showBottomProgress ?? false;
        ytBottomProgressHeight = clampNumber(
          res.yt_config.bottomProgressHeight
            ?? (DEFAULT_SETTINGS.yt_config.bottomProgressHeight ?? 2),
          1,
          20,
        );
      } else if (res.h5_config) {
        ytBlockNative = res.h5_config.blockNumKeys ?? true;
      }

      if (res.yt_subtitle) {
        ytSubtitleConfig = cloneYTSubtitleConfig(res.yt_subtitle);
        if (ytSubtitleConfig.style.fontFamilyPreset === "custom") {
          ytSubtitleConfig = cloneYTSubtitleConfig({
            ...ytSubtitleConfig,
            style: {
              ...ytSubtitleConfig.style,
              fontFamilyPreset: "default",
            },
          });
        }
        ytSubtitleManagedImportedFontId = ytSubtitleConfig.style.importedFontId;
        ytSubtitleEnabled = ytSubtitleConfig.enabled;
      }

      void loadYtSubtitleFontAssets();
      loaded = true;
    });

    if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      document.documentElement.classList.add("dark");
    }
  });

  $: {
    if (loaded && hasStorageApi("local")) {
      scheduleSettingsSave({
        ...(() => {
          const speedTestOptions = getBilibiliSpeedTestOptions();
          return {
            bb_cdn_test: {
              includeOverseas: bbCdnTestIncludeOverseas,
              autoSelectBest: bbCdnTestAutoSelectBest,
              sortBySpeed: bbCdnTestSortBySpeed,
              sampleSizeMiB: speedTestOptions.sampleSizeMiB,
              timeoutSeconds: speedTestOptions.timeoutSeconds,
            },
          };
        })(),
        enabled: globalEnabled,
        h5_enabled: h5Enabled,
        stats_speed_converter: statsSpeedConverter,
        ap_enabled: autoPauseEnabled,
        bnd_enabled: bndEnabled,
        yt_fast_pause: ytFastPause,
        fast_pause_master: fastPauseMaster,
        bb_subtitle: {
          enabled: bbSubtitleEnabled,
          targetMode: bbSubtitleTargetMode,
          targets: bbSubtitleTargetsList,
        },
        bb_quality: {
          enabled: bbQualityEnabled,
          targets: bbQualityTargetsList,
          targetQn: bbQualityTargetQn,
          defaultQn: bbQualityDefaultQn,
          blockedQns: bbQualityBlockedQns,
        },
        bb_block_space: bbBlockSpace,
        bb_config: {
          showBottomProgress: bbBottomProgressEnabled,
          bottomProgressHeight: clampNumber(bbBottomProgressHeight, 1, 20),
        },
        language: language,
        yt_config: {
          blockNativeSeek: ytBlockNative,
          alwaysUseOriginalAudio: ytAlwaysUseOriginalAudio,
          showCdnCountry: ytShowCdnCountry,
          showBottomProgress: ytBottomProgressEnabled,
          bottomProgressHeight: clampNumber(ytBottomProgressHeight, 1, 20),
        },
        yt_subtitle: {
          ...cloneYTSubtitleConfig(ytSubtitleConfig),
          enabled: ytSubtitleEnabled,
        },
        ui_state: sectionOpen,
        yt_member_block: ytMemberBlock,
        yt_member_block_mode: ytMemberBlockMode,
        yt_member_blocklist: ytMemberBlocklist,
        yt_member_allowlist: ytMemberAllowlist,
        bb_cdn: {
          enabled: bbCdnEnabled,
          node: bbCdnNode,
          bangumiMode: bbCdnBangumi,
        },
        bb_thread_ripper: { ...bbThreadRipper },
        bb_no_p2p: { ...bbNoP2p },
      });
    }
  }

  onDestroy(() => {
    notifyPopupFocusOverride(false);
    if (bbSubtitleAddCurrentStatusTimer) {
      clearTimeout(bbSubtitleAddCurrentStatusTimer);
      bbSubtitleAddCurrentStatusTimer = null;
    }
    if (bbQualityAddCurrentStatusTimer) {
      clearTimeout(bbQualityAddCurrentStatusTimer);
      bbQualityAddCurrentStatusTimer = null;
    }
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    flushSettingsSave();
  });

  function navigate(view: string) {
    bbSubtitleTargetsTooltipOpen = false;
    bbQualityTargetsTooltipOpen = false;
    if (!globalEnabled) return;
    currentView = view;
  }

  function toggleSection(section: "general" | "youtube" | "bilibili") {
    bbSubtitleTargetsTooltipOpen = false;
    bbQualityTargetsTooltipOpen = false;
    ytSubtitleFollowNativeTooltipOpen = false;
    ytSubtitleCompatiblePluginTranslateTooltipOpen = false;
    sectionOpen[section] = !sectionOpen[section];
  }

  function toggleBilibiliSubtitleTargetsTooltip() {
    bbSubtitleTargetsTooltipOpen = !bbSubtitleTargetsTooltipOpen;
  }

  function closeBilibiliSubtitleTargetsTooltip() {
    bbSubtitleTargetsTooltipOpen = false;
  }

  function toggleBilibiliQualityTargetsTooltip() {
    bbQualityTargetsTooltipOpen = !bbQualityTargetsTooltipOpen;
  }

  function closeBilibiliQualityTargetsTooltip() {
    bbQualityTargetsTooltipOpen = false;
  }

  function toggleYtSubtitleFollowNativeTooltip() {
    ytSubtitleFollowNativeTooltipOpen = !ytSubtitleFollowNativeTooltipOpen;
  }

  function closeYtSubtitleFollowNativeTooltip() {
    ytSubtitleFollowNativeTooltipOpen = false;
  }

  function toggleYtSubtitleCompatiblePluginTranslateTooltip() {
    ytSubtitleCompatiblePluginTranslateTooltipOpen = !ytSubtitleCompatiblePluginTranslateTooltipOpen;
  }

  function closeYtSubtitleCompatiblePluginTranslateTooltip() {
    ytSubtitleCompatiblePluginTranslateTooltipOpen = false;
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      showLangMenu = false;
      closeBilibiliSubtitleTargetsTooltip();
      closeBilibiliQualityTargetsTooltip();
      closeYtSubtitleFollowNativeTooltip();
      closeYtSubtitleCompatiblePluginTranslateTooltip();
    }
  }

  $: if (bbSubtitleTargetMode !== "allowlist" && bbSubtitleTargetsTooltipOpen) {
    bbSubtitleTargetsTooltipOpen = false;
  }
</script>

<svelte:window on:keydown={handleWindowKeydown} />

<main
  class="w-[360px] h-[600px] glass-card text-primary font-sans select-none overflow-hidden relative flex flex-col"
  class:popup-main-density={currentView === "main"}
>
  {#if currentView === "main"}
    <div
      class="absolute inset-0 flex flex-col z-10"
      in:fade={{ duration: 300, easing: quintOut }}
    >
      <!-- Header -->
      <header
        class="relative z-30 flex shrink-0 items-center border-b border-black/5 px-4 dark:border-white/10"
        style="height: var(--popup-main-header-height);"
      >
        <h1
          class="text-xl font-light tracking-wide text-transparent bg-clip-text bg-gradient-to-r from-gray-900 to-gray-600 dark:from-white dark:to-white/70 drop-shadow-sm"
          style="font-family: 'Outfit', sans-serif;"
        >
          {t("title")}
        </h1>

        <div class="ml-auto flex items-center gap-1.5">
          <div class="relative">
            <button
              class="flex h-8 w-8 items-center justify-center rounded-full border border-white/40 bg-white/40 text-gray-500 shadow-sm transition-colors hover:bg-white/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400/30 dark:border-white/10 dark:bg-white/5 dark:text-white/60 dark:hover:bg-white/10"
              type="button"
              aria-label={t("language")}
              aria-expanded={showLangMenu}
              title={t("language")}
              on:click|stopPropagation={() => (showLangMenu = !showLangMenu)}
            >
              <svg
                class="h-4 w-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129"
                />
              </svg>
            </button>

            {#if showLangMenu}
              <div
                class="absolute right-0 top-full z-50 mt-2 flex origin-top-right flex-col gap-1 rounded-xl p-1 glass-card"
                transition:slide|local={{ duration: 200 }}
              >
                <button
                  class="whitespace-nowrap rounded-md px-2 py-1 text-center text-[12px] transition-colors {language ===
                  'auto'
                    ? 'text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/5 dark:bg-blue-400/10'
                    : 'text-gray-600 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10'}"
                  on:click={() => {
                    language = "auto";
                    showLangMenu = false;
                  }}
                >
                  <span class="relative z-10">{t("lang_auto")}</span>
                </button>
                <button
                  class="whitespace-nowrap rounded-md px-2 py-1 text-center text-[12px] transition-colors {language ===
                  'en'
                    ? 'text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/5 dark:bg-blue-400/10'
                    : 'text-gray-600 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10'}"
                  on:click={() => {
                    language = "en";
                    showLangMenu = false;
                  }}
                >
                  <span class="relative z-10">{t("lang_en")}</span>
                </button>
                <button
                  class="whitespace-nowrap rounded-md px-2 py-1 text-center text-[12px] transition-colors {language ===
                  'zh'
                    ? 'text-blue-600 dark:text-blue-400 font-semibold bg-blue-500/5 dark:bg-blue-400/10'
                    : 'text-gray-600 dark:text-white/70 hover:bg-black/5 dark:hover:bg-white/10'}"
                  on:click={() => {
                    language = "zh";
                    showLangMenu = false;
                  }}
                >
                  <span class="relative z-10">{t("lang_zh")}</span>
                </button>
              </div>

              <button
                type="button"
                class="fixed inset-0 z-40 m-0 cursor-default border-0 bg-transparent p-0"
                aria-label={t("close_language_menu")}
                on:click={() => (showLangMenu = false)}
              ></button>
            {/if}
          </div>

          <button
            class="group relative inline-flex h-8 w-12 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/30"
            type="button"
            aria-pressed={globalEnabled}
            on:click={() => (globalEnabled = !globalEnabled)}
            title="Master Switch"
          >
            <span
              class="relative inline-flex h-6 w-11 items-center rounded-full border border-black/5 shadow-lg backdrop-blur-md transition-all duration-300 dark:border-white/20 {globalEnabled
                ? 'bg-emerald-500'
                : 'bg-black/5 dark:bg-white/10'}"
              style={globalEnabled
                ? "background: rgba(16, 185, 129, 0.8); box-shadow: 0 0 12px rgba(16, 185, 129, 0.35);"
                : ""}
            >
              <span
                class="absolute left-0.5 h-5 w-5 rounded-full bg-white shadow-md transition-transform duration-300 ease-in-out"
                class:translate-x-5={globalEnabled}
              ></span>
            </span>
          </button>
        </div>
      </header>

      <!-- Content -->
      <div
        class="relative z-10 flex-1 space-y-2 overflow-y-auto px-3 py-1.5 pb-3 no-scrollbar"
      >
        <!-- SECTION: GENERAL -->
        <SectionCard
          title={t("general")}
          iconColor="blue"
          density="main"
          isOpen={sectionOpen["general"]}
          enabled={globalEnabled}
          onToggle={() => toggleSection("general")}
        >
          <!-- H5 Enhancer Item -->
          <ToggleItem
            title={t("enhancer_title")}
            desc={t("enhancer_desc")}
            checked={h5Enabled}
            iconColor="blue"
            density="main"
            disabled={!globalEnabled}
            onClick={() => globalEnabled && (h5Enabled = !h5Enabled)}
            onSettings={() => navigate("h5-settings")}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                /></svg
              >
            </div>
          </ToggleItem>

          <ToggleItem
            title={t("stats_speed_converter")}
            desc={t("stats_speed_converter_desc")}
            checked={statsSpeedConverter}
            iconColor="blue"
            density="main"
            disabled={!globalEnabled}
            onClick={() =>
              globalEnabled && (statsSpeedConverter = !statsSpeedConverter)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M3 17h4v-5H3v5zm7 0h4V7h-4v10zm7 0h4V4h-4v13z"
                />
              </svg>
            </div>
          </ToggleItem>

          <!-- Auto Pause Item -->
          <ToggleItem
            title={t("autopause_title")}
            desc={t("autopause_desc")}
            checked={autoPauseEnabled}
            iconColor="pink"
            density="main"
            disabled={!globalEnabled}
            onClick={() =>
              globalEnabled && (autoPauseEnabled = !autoPauseEnabled)}
            onSettings={() => navigate("ap-settings")}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z"
                /></svg
              >
            </div>
          </ToggleItem>

          <!-- Fast Pause Accordion -->
          <AccordionItem
            title={t("fast_pause_master")}
            desc={t("fast_pause_desc")}
            iconColor="indigo"
            density="main"
            isOpen={fastPauseOpen}
            masterChecked={fastPauseMaster}
            disabled={!globalEnabled}
            onToggleOpen={() => (fastPauseOpen = !fastPauseOpen)}
            onToggleMaster={() =>
              globalEnabled && (fastPauseMaster = !fastPauseMaster)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M13 10V3L4 14h7v7l9-11h-7z"
                /></svg
              >
            </div>
            <div slot="content" class="space-y-1">
              <!-- Bilibili -->
              <ToggleItem
                title="Bilibili"
                checked={bndEnabled}
                iconColor="indigo"
                density="main"
                compact={true}
                disabled={!globalEnabled || !fastPauseMaster}
                onClick={() =>
                  globalEnabled &&
                  fastPauseMaster &&
                  (bndEnabled = !bndEnabled)}
              >
                <div
                  slot="icon"
                  class="w-full h-full flex items-center justify-center"
                >
                  <!-- Bilibili Icon -->
                  <svg
                    class="w-4 h-4"
                    viewBox="0 0 24 24"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      clip-rule="evenodd"
                      d="M4.977 3.561a1.31 1.31 0 111.818-1.884l2.828 2.728c.08.078.149.163.205.254h4.277a1.32 1.32 0 01.205-.254l2.828-2.728a1.31 1.31 0 011.818 1.884L17.82 4.66h.848A5.333 5.333 0 0124 9.992v7.34a5.333 5.333 0 01-5.333 5.334H5.333A5.333 5.333 0 010 17.333V9.992a5.333 5.333 0 015.333-5.333h.781L4.977 3.56zm.356 3.67a2.667 2.667 0 00-2.666 2.667v7.529a2.667 2.667 0 002.666 2.666h13.334a2.667 2.667 0 002.666-2.666v-7.53a2.667 2.667 0 00-2.666-2.666H5.333zm1.334 5.192a1.333 1.333 0 112.666 0v1.192a1.333 1.333 0 11-2.666 0v-1.192zM16 11.09c-.736 0-1.333.597-1.333 1.333v1.192a1.333 1.333 0 102.666 0v-1.192c0-.736-.597-1.333-1.333-1.333z"
                      fill="currentColor"
                      fill-rule="evenodd"
                    ></path>
                  </svg>
                </div>
              </ToggleItem>
              <!-- YouTube -->
              <ToggleItem
                title="YouTube"
                checked={ytFastPause}
                iconColor="indigo"
                density="main"
                compact={true}
                disabled={!globalEnabled || !fastPauseMaster}
                onClick={() =>
                  globalEnabled &&
                  fastPauseMaster &&
                  (ytFastPause = !ytFastPause)}
              >
                <div
                  slot="icon"
                  class="w-full h-full flex items-center justify-center"
                >
                  <svg
                    class="w-4 h-4"
                    viewBox="0 0 28.57 20"
                    xmlns="http://www.w3.org/2000/svg"
                  >
                    <path
                      d="M27.9727 3.12324C27.6435 1.89323 26.6768 0.926623 25.4468 0.597366C23.2197 2.24288e-07 14.285 0 14.285 0C14.285 0 5.35042 2.24288e-07 3.12323 0.597366C1.89323 0.926623 0.926623 1.89323 0.597366 3.12324C2.24288e-07 5.35042 0 10 0 10C0 10 2.24288e-07 14.6496 0.597366 16.8768C0.926623 18.1068 1.89323 19.0734 3.12323 19.4026C5.35042 20 14.285 20 14.285 20C14.285 20 23.2197 20 25.4468 19.4026C26.6768 19.0734 27.6435 18.1068 27.9727 16.8768C28.5701 14.6496 28.5701 10 28.5701 10C28.5701 10 28.5677 5.35042 27.9727 3.12324Z"
                      fill="currentColor"
                    ></path>
                    <path
                      d="M11.4253 14.2854L18.8477 10.0004L11.4253 5.71533V14.2854Z"
                      fill="white"
                    ></path>
                  </svg>
                </div>
              </ToggleItem>
            </div>
          </AccordionItem>
        </SectionCard>

        <!-- SECTION: YOUTUBE -->
        <SectionCard
          title="YouTube"
          iconColor="red"
          density="main"
          isOpen={sectionOpen["youtube"]}
          enabled={globalEnabled}
          onToggle={() => toggleSection("youtube")}
        >
          <!-- Block Seek -->
          <ToggleItem
            title={t("block_seek")}
            desc={t("block_seek_desc")}
            checked={ytBlockNative}
            iconColor="red"
            density="main"
            disabled={!globalEnabled}
            onClick={() => globalEnabled && (ytBlockNative = !ytBlockNative)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"
                /></svg
              >
            </div>
          </ToggleItem>

          <ToggleItem
            title={t("yt_original_audio")}
            desc={t("yt_original_audio_desc")}
            checked={ytAlwaysUseOriginalAudio}
            iconColor="red"
            density="main"
            disabled={!globalEnabled}
            onClick={() =>
              globalEnabled &&
              (ytAlwaysUseOriginalAudio = !ytAlwaysUseOriginalAudio)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9 18V6l10-2v12"
                />
                <circle cx="6" cy="18" r="3" stroke-width="2" />
                <circle cx="16" cy="16" r="3" stroke-width="2" />
              </svg>
            </div>
          </ToggleItem>

          <ToggleItem
            title={t("yt_cdn_status")}
            desc={t("yt_cdn_status_desc")}
            checked={ytShowCdnCountry}
            iconColor="red"
            density="main"
            disabled={!globalEnabled}
            onClick={() =>
              globalEnabled && (ytShowCdnCountry = !ytShowCdnCountry)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <circle cx="12" cy="12" r="9" stroke-width="2" />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M3 12h18M12 3a15 15 0 010 18M12 3a15 15 0 000 18"
                />
              </svg>
            </div>
          </ToggleItem>

          <AccordionItem
            title={t("yt_subtitle_remember_native_toggle")}
            desc={t("yt_subtitle_remember_native_toggle_desc")}
            iconColor="red"
            density="main"
            isOpen={ytSubtitleRememberOpen}
            masterChecked={ytSubtitleRememberEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (ytSubtitleRememberOpen = !ytSubtitleRememberOpen)}
            onToggleMaster={() =>
              globalEnabled &&
              updateYtSubtitleRememberEnabled(!ytSubtitleRememberEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M4 6h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6Z"
                />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M8 11h3M13 11h3M8 14h5"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-3 px-1">
              <label class="block space-y-2">
                <div class="flex items-center justify-between gap-3">
                  <span class="text-[11px] font-medium text-gray-700 dark:text-white/80">
                    {t("yt_subtitle_remember_native_toggle_mode")}
                  </span>
                </div>
                <select
                  class="w-full rounded-xl border border-black/8 bg-white/80 px-3 py-2 text-[12px] text-gray-800 outline-none transition focus:border-red-400 focus:ring-2 focus:ring-red-500/15 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/85 disabled:opacity-50 disabled:cursor-not-allowed"
                  value={ytSubtitleRememberMode}
                  disabled={!globalEnabled || !ytSubtitleRememberEnabled}
                  on:change={(event) =>
                    updateYtSubtitleRememberMode(readTextValue(event))}
                >
                  <option value="global">
                    {t("yt_subtitle_remember_native_toggle_mode_global")}
                  </option>
                  <option value="channel">
                    {t("yt_subtitle_remember_native_toggle_mode_channel")}
                  </option>
                </select>
              </label>
            </div>
          </AccordionItem>

          <AccordionItem
            title={t("yt_bottom_progress")}
            desc={t("yt_bottom_progress_desc")}
            iconColor="red"
            density="main"
            isOpen={ytBottomProgressOpen}
            masterChecked={ytBottomProgressEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (ytBottomProgressOpen = !ytBottomProgressOpen)}
            onToggleMaster={() =>
              globalEnabled &&
              (ytBottomProgressEnabled = !ytBottomProgressEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M4 18h16"
                />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M7 14h10"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <label class="settings-field settings-field-wide block">
                  <div class="setting-line">
                    <span class="setting-label">{t("yt_bottom_progress_height")}</span>
                    <span class="setting-value">{ytBottomProgressHeight}px</span>
                  </div>
                  <div class="settings-progress-preview mt-2">
                    <div class="settings-progress-frame">
                      <div
                        class="settings-progress-track"
                        style={`height: ${ytBottomProgressHeight}px`}
                      >
                        <div class="settings-progress-fill"></div>
                      </div>
                    </div>
                  </div>
                  <input
                    type="range"
                    min="1"
                    max="20"
                    step="1"
                    value={ytBottomProgressHeight}
                    style={`--vb-yt-range-fill: ${(
                      ((ytBottomProgressHeight - 1) / 19) *
                      100
                    ).toFixed(1)}%`}
                    class="settings-range settings-range-youtube disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!globalEnabled || !ytBottomProgressEnabled}
                    on:input={(event) =>
                      (ytBottomProgressHeight = clampNumber(
                        readInputNumber(event, ytBottomProgressHeight),
                        1,
                        20,
                      ))}
                  />
                </label>
              </div>
            </div>
          </AccordionItem>

          <AccordionItem
            title={t("yt_subtitle_overlay")}
            desc={t("yt_subtitle_overlay_desc")}
            iconColor="red"
            density="main"
            isOpen={ytSubtitleOpen}
            masterChecked={ytSubtitleEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (ytSubtitleOpen = !ytSubtitleOpen)}
            onToggleMaster={() =>
              globalEnabled && (ytSubtitleEnabled = !ytSubtitleEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M4 6h16v9a2 2 0 0 1-2 2H9l-5 4V8a2 2 0 0 1 2-2Z"
                />
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M8 10h8M8 13h5"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <div class="settings-panel-header">
                  <div class="settings-panel-title">{t("yt_subtitle_basic")}</div>
                </div>

                <div class="settings-field setting-line">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="setting-label">{t("yt_subtitle_follow_native_toggle")}</span>

                    <div class="relative flex shrink-0 items-center">
                      <button
                        type="button"
                        aria-controls="yt-subtitle-follow-native-tooltip"
                        aria-expanded={ytSubtitleFollowNativeTooltipOpen}
                        class="relative z-50 flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-black/5 text-[10px] font-bold text-gray-400 outline-none transition-colors hover:bg-black/10 hover:text-gray-600 focus:bg-cyan-500/10 focus:text-cyan-600 dark:bg-white/10 dark:text-white/40 dark:hover:bg-white/20 dark:hover:text-white/70 dark:focus:bg-cyan-500/20 dark:focus:text-cyan-300"
                        on:click|stopPropagation={toggleYtSubtitleFollowNativeTooltip}
                      >
                        ?
                      </button>

                      {#if ytSubtitleFollowNativeTooltipOpen}
                        <div
                          id="yt-subtitle-follow-native-tooltip"
                          role="tooltip"
                          class="absolute left-1/2 top-full z-50 mt-2 w-[220px] -translate-x-1/2 rounded-xl border border-black/5 bg-white/90 p-2.5 text-[10.5px] leading-relaxed text-gray-600 shadow-[0_8px_30px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-[#2A2D35]/95 dark:text-white/70"
                          in:fly|local={{ y: 6, duration: 180, opacity: 0.35, easing: quintOut }}
                          out:fade|local={{ duration: 120 }}
                        >
                          {t("yt_subtitle_follow_native_toggle_desc")}
                        </div>

                        <button
                          type="button"
                          class="fixed inset-0 z-40 m-0 cursor-default border-0 bg-transparent p-0"
                          aria-label={t("yt_subtitle_follow_native_toggle_desc")}
                          on:click={closeYtSubtitleFollowNativeTooltip}
                        ></button>
                      {/if}
                    </div>
                  </div>

                  <button
                    type="button"
                    class={`relative h-6 w-11 shrink-0 rounded-full transition ${
                      ytSubtitleConfig.followNativeToggle
                        ? "bg-red-500"
                        : "bg-gray-300 dark:bg-white/15"
                    } ${ytSubtitleStyleDisabled ? "cursor-not-allowed opacity-50" : ""}`}
                    aria-pressed={ytSubtitleConfig.followNativeToggle}
                    disabled={ytSubtitleStyleDisabled}
                    on:click={() =>
                      !ytSubtitleStyleDisabled &&
                      updateYtSubtitleConfig({
                        followNativeToggle: !ytSubtitleConfig.followNativeToggle,
                      })}
                  >
                    <span
                      class={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition ${
                        ytSubtitleConfig.followNativeToggle ? "left-[22px]" : "left-0.5"
                      }`}
                    />
                  </button>
                </div>

                <div class="settings-field setting-line">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="setting-label">{t("yt_subtitle_compatible_plugin_translate")}</span>

                    <div class="relative flex shrink-0 items-center">
                      <button
                        type="button"
                        aria-controls="yt-subtitle-compatible-plugin-translate-tooltip"
                        aria-expanded={ytSubtitleCompatiblePluginTranslateTooltipOpen}
                        class="relative z-50 flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-black/5 text-[10px] font-bold text-gray-400 outline-none transition-colors hover:bg-black/10 hover:text-gray-600 focus:bg-cyan-500/10 focus:text-cyan-600 dark:bg-white/10 dark:text-white/40 dark:hover:bg-white/20 dark:hover:text-white/70 dark:focus:bg-cyan-500/20 dark:focus:text-cyan-300"
                        on:click|stopPropagation={toggleYtSubtitleCompatiblePluginTranslateTooltip}
                      >
                        ?
                      </button>

                      {#if ytSubtitleCompatiblePluginTranslateTooltipOpen}
                        <div
                          id="yt-subtitle-compatible-plugin-translate-tooltip"
                          role="tooltip"
                          class="absolute left-1/2 top-full z-50 mt-2 w-[220px] -translate-x-1/2 rounded-xl border border-black/5 bg-white/90 p-2.5 text-[10.5px] leading-relaxed text-gray-600 shadow-[0_8px_30px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-[#2A2D35]/95 dark:text-white/70"
                          in:fly|local={{ y: 6, duration: 180, opacity: 0.35, easing: quintOut }}
                          out:fade|local={{ duration: 120 }}
                        >
                          {t("yt_subtitle_compatible_plugin_translate_desc")}
                        </div>

                        <button
                          type="button"
                          class="fixed inset-0 z-40 m-0 cursor-default border-0 bg-transparent p-0"
                          aria-label={t("yt_subtitle_compatible_plugin_translate_desc")}
                          on:click={closeYtSubtitleCompatiblePluginTranslateTooltip}
                        ></button>
                      {/if}
                    </div>
                  </div>
                  <button
                    type="button"
                    class={`relative h-6 w-11 shrink-0 rounded-full transition ${
                      ytSubtitleConfig.compatibleWithPluginTranslate
                        ? "bg-red-500"
                        : "bg-gray-300 dark:bg-white/15"
                    } ${ytSubtitleStyleDisabled ? "cursor-not-allowed opacity-50" : ""}`}
                    aria-pressed={ytSubtitleConfig.compatibleWithPluginTranslate}
                    disabled={ytSubtitleStyleDisabled}
                    on:click={() =>
                      !ytSubtitleStyleDisabled &&
                      updateYtSubtitleConfig({
                        compatibleWithPluginTranslate: !ytSubtitleConfig.compatibleWithPluginTranslate,
                      })}
                  >
                    <span
                      class={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition ${
                        ytSubtitleConfig.compatibleWithPluginTranslate ? "left-[22px]" : "left-0.5"
                      }`}
                    />
                  </button>
                </div>

                <div class="settings-grid mt-2">
                  <label class="settings-field settings-field-wide space-y-2">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_font_family")}</span>
                    </div>
                    <select
                      class="settings-select"
                      value={getYtSubtitleFontSelectValue(ytSubtitleConfig)}
                      disabled={ytSubtitleStyleDisabled}
                      on:change={(event) =>
                        updateYtSubtitleFontSelection(
                          readTextValue(event),
                        )}
                    >
                      <option value="default">{t("yt_subtitle_font_default")}</option>
                      <option value="system-sans">{t("yt_subtitle_font_system_sans")}</option>
                      <option value="system-serif">{t("yt_subtitle_font_system_serif")}</option>
                      <option value="rounded">{t("yt_subtitle_font_rounded")}</option>
                      <option value="monospace-sans">{t("yt_subtitle_font_monospace_sans")}</option>
                      <option value="monospace-serif">{t("yt_subtitle_font_monospace_serif")}</option>
                      <option value="casual">{t("yt_subtitle_font_casual")}</option>
                      <option value="cursive">{t("yt_subtitle_font_cursive")}</option>
                      <option value="small-caps">{t("yt_subtitle_font_small_caps")}</option>
                      {#if ytSubtitleFontAssets.length > 0}
                        <optgroup label={t("yt_subtitle_font_imported_select")}>
                          {#each ytSubtitleFontAssets as asset}
                            <option value={`imported:${asset.id}`}>
                              {asset.displayName}
                            </option>
                          {/each}
                        </optgroup>
                      {/if}
                    </select>

                    {#if ytSubtitleCurrentFontCapabilities?.supportsCjk === false}
                      <div class="text-[11px] text-amber-600 dark:text-amber-300">
                        {t("yt_subtitle_font_cjk_fallback_hint")}
                      </div>
                    {/if}
                  </label>

                  <div class="settings-field settings-field-wide space-y-2">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_font_import")}</span>
                      <span class="setting-value">
                        {ytSubtitleFontAssets.length} {t("yt_subtitle_font_imported_count")}
                      </span>
                    </div>

                    <input
                      bind:this={ytSubtitleFontInputRef}
                      type="file"
                      accept={SUBTITLE_FONT_FILE_ACCEPT}
                      class="hidden"
                      on:change={handleYtSubtitleFontFileChange}
                    />

                    <div class="grid grid-cols-[minmax(0,1fr),auto] gap-2">
                      <select
                        class="settings-select"
                        value={ytSubtitleManagedImportedFontId}
                        disabled={ytSubtitleFontAssets.length === 0}
                        on:change={(event) =>
                          updateYtSubtitleManagedImportedFont(
                            readTextValue(event),
                          )}
                      >
                        {#if ytSubtitleFontAssets.length === 0}
                          <option value="">{t("yt_subtitle_font_imported_empty")}</option>
                        {/if}
                        {#each ytSubtitleFontAssets as asset}
                          <option value={asset.id}>
                            {asset.displayName}
                          </option>
                        {/each}
                      </select>

                      <button
                        type="button"
                        class="settings-button"
                        disabled={!ytSubtitleFontStoreSupported || ytSubtitleFontImporting}
                        on:click={openYtSubtitleFontPicker}
                      >
                        {ytSubtitleFontImporting
                          ? t("yt_subtitle_font_importing")
                          : t("yt_subtitle_font_import_button")}
                      </button>
                    </div>

                    <div class="setting-line">
                      <span class="min-w-0 truncate text-[10.5px] text-gray-500 dark:text-white/50">
                        {ytSubtitleManagedImportedFontId
                          ? formatFileSize(
                              ytSubtitleFontAssets.find(
                                (asset) => asset.id === ytSubtitleManagedImportedFontId,
                              )?.size ?? 0,
                            )
                          : t("yt_subtitle_font_import_hint")}
                      </span>
                      <button
                        type="button"
                        class="settings-button settings-button-danger min-h-0 px-2 py-1 text-[11px]"
                        disabled={!ytSubtitleManagedImportedFontId}
                        on:click={removeSelectedYtSubtitleFont}
                      >
                        {t("remove_tag")}
                      </button>
                    </div>

                    {#if ytSubtitleFontStatus}
                      <div
                        class:text-emerald-600={ytSubtitleFontStatusTone === "success"}
                        class:text-red-500={ytSubtitleFontStatusTone === "error"}
                        class="text-[11px] text-gray-500 dark:text-white/60"
                      >
                        {ytSubtitleFontStatus}
                      </div>
                    {/if}
                  </div>

                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_font_size")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.fontScale}%</span>
                    </div>
                    <input
                      type="range"
                      min="40"
                      max="220"
                      step="5"
                      value={ytSubtitleConfig.style.fontScale}
                      class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={ytSubtitleStyleDisabled}
                      on:input={(event) =>
                        updateYtSubtitleStyle({
                          fontScale: clampNumber(
                            readInputNumber(event, ytSubtitleConfig.style.fontScale),
                            40,
                            220,
                          ),
                        })}
                    />
                  </label>

                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_font_weight")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.fontWeight}</span>
                    </div>
                    <input
                      type="range"
                      min="100"
                      max="900"
                      step="100"
                      value={ytSubtitleConfig.style.fontWeight}
                      class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={ytSubtitleStyleDisabled}
                      on:input={(event) =>
                        updateYtSubtitleStyle({
                          fontWeight: clampNumber(
                            readInputNumber(event, ytSubtitleConfig.style.fontWeight),
                            100,
                            900,
                          ),
                        })}
                    />
                  </label>
                </div>
              </div>

              <div class="settings-panel">
                <div class="settings-panel-header">
                  <div class="settings-panel-title">{t("yt_subtitle_colors")}</div>
                </div>

                <div class="settings-grid">
                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_text_color")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.color}</span>
                    </div>
                    <div class="settings-color-row">
                      <input
                        type="color"
                        value={ytSubtitleConfig.style.color}
                        class="settings-color-input disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={ytSubtitleStyleDisabled}
                        on:input={(event) =>
                          updateYtSubtitleStyle({
                            color: normalizeHexColor(
                              readTextValue(event),
                              DEFAULT_SETTINGS.yt_subtitle.style.color,
                            ),
                          })}
                      />
                    </div>
                  </label>

                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_text_opacity")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.textOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={ytSubtitleConfig.style.textOpacity}
                      class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={ytSubtitleStyleDisabled}
                      on:input={(event) =>
                        updateYtSubtitleStyle({
                          textOpacity: clampNumber(
                            readInputNumber(event, ytSubtitleConfig.style.textOpacity),
                            0,
                            100,
                          ),
                        })}
                    />
                  </label>

                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_background_color")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.backgroundColor}</span>
                    </div>
                    <div class="settings-color-row">
                      <input
                        type="color"
                        value={ytSubtitleConfig.style.backgroundColor}
                        class="settings-color-input disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={ytSubtitleStyleDisabled}
                        on:input={(event) =>
                          updateYtSubtitleStyle({
                            backgroundColor: normalizeHexColor(
                              readTextValue(event),
                              DEFAULT_SETTINGS.yt_subtitle.style.backgroundColor,
                            ),
                          })}
                      />
                    </div>
                  </label>

                  <label class="settings-field">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_background_opacity")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.backgroundOpacity}%</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="100"
                      step="1"
                      value={ytSubtitleConfig.style.backgroundOpacity}
                      class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={ytSubtitleStyleDisabled}
                      on:input={(event) =>
                        updateYtSubtitleStyle({
                          backgroundOpacity: clampNumber(
                            readInputNumber(event, ytSubtitleConfig.style.backgroundOpacity),
                            0,
                            100,
                          ),
                        })}
                    />
                  </label>

                  <label class="settings-field settings-field-wide">
                    <div class="setting-line">
                      <span class="setting-label">{t("yt_subtitle_background_radius")}</span>
                      <span class="setting-value">{ytSubtitleConfig.style.borderRadius}px</span>
                    </div>
                    <input
                      type="range"
                      min="0"
                      max="20"
                      step="1"
                      value={ytSubtitleConfig.style.borderRadius}
                      class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={ytSubtitleStyleDisabled}
                      on:input={(event) =>
                        updateYtSubtitleStyle({
                          borderRadius: clampNumber(
                            readInputNumber(event, ytSubtitleConfig.style.borderRadius),
                            0,
                            20,
                          ),
                        })}
                    />
                  </label>
                </div>
              </div>

              <div class="settings-panel">
                <div class="settings-panel-header">
                  <div class="settings-panel-title">{t("yt_subtitle_effects")}</div>
                  <button
                    type="button"
                    class="settings-button min-h-0 px-2 py-1 text-[11px]"
                    disabled={ytSubtitleStyleDisabled || !canAddYtSubtitleEffect()}
                    on:click={addYtSubtitleEffect}
                  >
                    {t("yt_subtitle_add_effect")}
                  </button>
                </div>

                <div class="space-y-2">
                  {#if ytSubtitleConfig.style.effects.length === 0}
                    <div class="rounded-xl border border-dashed border-black/10 bg-white/35 px-3 py-2 text-[11px] text-gray-500 dark:border-white/10 dark:bg-white/[0.03] dark:text-white/55">
                      {t("yt_subtitle_effect_empty")}
                    </div>
                  {/if}

                  {#each ytSubtitleConfig.style.effects as effect, effectIndex (effect.type)}
                    <div class="settings-field settings-field-wide space-y-2">
                      <div class="grid grid-cols-[minmax(0,1fr),auto] gap-2">
                        <select
                          class="settings-select"
                          value={effect.type}
                          disabled={ytSubtitleStyleDisabled}
                          on:change={(event) =>
                            updateYtSubtitleEffectType(
                              effectIndex,
                              readTextValue(event),
                            )}
                        >
                          {#each getAvailableYtSubtitleEffectTypes(effectIndex) as effectType}
                            <option value={effectType}>
                              {effectIndex + 1}. {t(getYtSubtitleEffectTypeNameKey(effectType))}
                            </option>
                          {/each}
                        </select>

                        <button
                          type="button"
                          class="settings-button settings-button-danger"
                          disabled={ytSubtitleStyleDisabled}
                          on:click={() => removeYtSubtitleEffect(effectIndex)}
                        >
                          {t("remove_tag")}
                        </button>
                      </div>

                      <div class="settings-grid">
                        <label class="settings-field">
                          <div class="setting-line">
                            <span class="setting-label">{t(getYtSubtitleEffectSizeLabel(effect.type))}</span>
                            <span class="setting-value">{formatSliderNumber(effect.size)}px</span>
                          </div>
                          <input
                            type="range"
                            min="0"
                            max="6"
                            step="0.5"
                            value={effect.size}
                            class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={ytSubtitleStyleDisabled}
                            on:input={(event) =>
                              updateYtSubtitleEffect(effectIndex, {
                                size: clampNumber(
                                  readInputNumber(event, effect.size),
                                  0,
                                  6,
                                ),
                              })}
                          />
                        </label>

                        <label class="settings-field">
                          <div class="setting-line">
                            <span class="setting-label">{t(getYtSubtitleEffectStrengthLabel(effect.type))}</span>
                            <span class="setting-value">{effect.strength}%</span>
                          </div>
                          <input
                            type="range"
                            min="0"
                            max="100"
                            step="1"
                            value={effect.strength}
                            class="settings-range disabled:cursor-not-allowed disabled:opacity-50"
                            disabled={ytSubtitleStyleDisabled}
                            on:input={(event) =>
                              updateYtSubtitleEffect(effectIndex, {
                                strength: clampNumber(
                                  readInputNumber(event, effect.strength),
                                  0,
                                  100,
                                ),
                              })}
                          />
                        </label>
                      </div>
                    </div>
                  {/each}
                </div>
              </div>
            </div>
          </AccordionItem>

          <!-- Hide Members Videos -->
          <AccordionItem
            title={t("yt_member_block")}
            desc={t("yt_member_block_desc")}
            iconColor="red"
            density="main"
            isOpen={ytMemberOpen}
            masterChecked={ytMemberBlock}
            disabled={!globalEnabled}
            onToggleOpen={() => (ytMemberOpen = !ytMemberOpen)}
            onToggleMaster={() =>
              globalEnabled && (ytMemberBlock = !ytMemberBlock)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center text-red-500"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                viewBox="0 0 24 24"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                stroke="currentColor"
              >
                <path
                  d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"
                />
                <path d="M14.084 14.158a3 3 0 0 1-4.242-4.242" />
                <path
                  d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"
                />
                <path d="m2 2 20 20" />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <div class="settings-segmented settings-segmented-3">
                  <button
                    type="button"
                    class={`settings-segment ${ytMemberBlockMode === "all" ? "settings-segment-active-red" : ""}`}
                    disabled={!globalEnabled || !ytMemberBlock}
                    on:click={() =>
                      globalEnabled &&
                      ytMemberBlock &&
                      (ytMemberBlockMode = "all")}
                  >
                    {t("yt_member_mode_all_short")}
                  </button>
                  <button
                    type="button"
                    class={`settings-segment ${ytMemberBlockMode === "blocklist" ? "settings-segment-active-red" : ""}`}
                    disabled={!globalEnabled || !ytMemberBlock}
                    on:click={() =>
                      globalEnabled &&
                      ytMemberBlock &&
                      (ytMemberBlockMode = "blocklist")}
                  >
                    {t("yt_member_mode_blocklist_short")}
                  </button>
                  <button
                    type="button"
                    class={`settings-segment ${ytMemberBlockMode === "allowlist" ? "settings-segment-active-red" : ""}`}
                    disabled={!globalEnabled || !ytMemberBlock}
                    on:click={() =>
                      globalEnabled &&
                      ytMemberBlock &&
                      (ytMemberBlockMode = "allowlist")}
                  >
                    {t("yt_member_mode_allowlist_short")}
                  </button>
                </div>
              </div>

              {#if ytMemberBlockMode === "blocklist"}
                <div class="settings-panel">
                  <div class="settings-panel-header">
                    <span class="settings-panel-title">
                      {t("yt_member_blocklist_label")}
                    </span>
                    <span class="settings-status-pill border-black/5 bg-black/[0.03] text-gray-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/50">
                      {ytMemberBlocklist.length}
                    </span>
                  </div>

                  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                  <div
                    class="settings-token-box settings-token-box-red no-scrollbar flex flex-wrap gap-1.5 cursor-text {ytMemberBlocklist.length === 0 ? 'items-start' : 'items-center'}"
                    on:click={(e) => {
                      if (e.target === e.currentTarget) {
                        document.getElementById("blocklist-input")?.focus();
                      }
                    }}
                  >
                    {#each ytMemberBlocklist as item, i}
                      {#if editingTag?.mode === "block" && editingTag?.index === i}
                        <input
                          bind:this={tagInputRef}
                          class="min-w-[84px] max-w-full rounded-lg border border-red-400/40 bg-white px-2 py-1 text-xs font-mono text-gray-800 outline-none shadow-inner focus:ring-2 focus:ring-red-400/15 dark:bg-black/35 dark:text-white/90"
                          style="width: {Math.max(8, editingValue.length + 3)}ch;"
                          bind:value={editingValue}
                          on:blur={finishEditingTag}
                          on:keydown={(e) => {
                            if (e.key === "Enter") finishEditingTag();
                            if (e.key === "Escape") cancelEditingTag();
                          }}
                        />
                      {:else}
                        <div
                          class="group flex max-w-full flex-shrink-0 cursor-default items-center gap-1 rounded-lg border border-black/5 bg-white/65 py-1 pl-2.5 pr-1 text-xs text-gray-700 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-all hover:border-red-400/30 hover:bg-white dark:border-white/10 dark:bg-black/20 dark:text-white/80 dark:hover:bg-black/40"
                          title={item}
                        >
                          <span class="truncate font-mono group-hover:text-black dark:group-hover:text-white">
                            {item}
                          </span>
                          <button
                            type="button"
                            class="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-300 transition-colors hover:bg-black/5 hover:text-gray-600 dark:text-white/30 dark:hover:bg-white/10 dark:hover:text-white/70"
                            on:click|stopPropagation={() =>
                              startEditingTag("block", i, item)}
                            aria-label={item}
                          >
                            <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                              <path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L8.25 18.402 4.5 19.5l1.098-3.75L16.862 4.487Z" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            class="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-300 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-white/30 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                            on:click|stopPropagation={() => removeTag("block", i)}
                            aria-label={t("remove_tag")}
                          >
                            <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      {/if}
                    {/each}
                    {#if editingTag?.mode !== "block"}
                      <input
                        id="blocklist-input"
                        class="min-w-[96px] flex-1 bg-transparent px-1 py-1 text-xs font-mono font-medium text-gray-700 outline-none placeholder:text-gray-400/70 dark:text-white/80 dark:placeholder:text-white/30"
                        placeholder={t("yt_member_blocklist_placeholder")}
                        disabled={!globalEnabled || !ytMemberBlock}
                        bind:value={newBlockItem}
                        on:keydown={(e) => handleTagKeyDown(e, "block")}
                        on:paste={(e) => handleTagPaste(e, "block")}
                        on:blur={() => addTags("block", newBlockItem)}
                        spellcheck="false"
                      />
                    {/if}
                  </div>
                </div>
              {/if}

              {#if ytMemberBlockMode === "allowlist"}
                <div class="settings-panel">
                  <div class="settings-panel-header">
                    <span class="settings-panel-title">
                      {t("yt_member_allowlist_label")}
                    </span>
                    <span class="settings-status-pill border-black/5 bg-black/[0.03] text-gray-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/50">
                      {ytMemberAllowlist.length}
                    </span>
                  </div>

                  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                  <div
                    class="settings-token-box settings-token-box-red no-scrollbar flex flex-wrap gap-1.5 cursor-text {ytMemberAllowlist.length === 0 ? 'items-start' : 'items-center'}"
                    on:click={(e) => {
                      if (e.target === e.currentTarget) {
                        document.getElementById("allowlist-input")?.focus();
                      }
                    }}
                  >
                    {#each ytMemberAllowlist as item, i}
                      {#if editingTag?.mode === "allow" && editingTag?.index === i}
                        <input
                          bind:this={tagInputRef}
                          class="min-w-[84px] max-w-full rounded-lg border border-red-400/40 bg-white px-2 py-1 text-xs font-mono text-gray-800 outline-none shadow-inner focus:ring-2 focus:ring-red-400/15 dark:bg-black/35 dark:text-white/90"
                          style="width: {Math.max(8, editingValue.length + 3)}ch;"
                          bind:value={editingValue}
                          on:blur={finishEditingTag}
                          on:keydown={(e) => {
                            if (e.key === "Enter") finishEditingTag();
                            if (e.key === "Escape") cancelEditingTag();
                          }}
                        />
                      {:else}
                        <div
                          class="group flex max-w-full flex-shrink-0 cursor-default items-center gap-1 rounded-lg border border-black/5 bg-white/65 py-1 pl-2.5 pr-1 text-xs text-gray-700 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-all hover:border-red-400/30 hover:bg-white dark:border-white/10 dark:bg-black/20 dark:text-white/80 dark:hover:bg-black/40"
                          title={item}
                        >
                          <span class="truncate font-mono group-hover:text-black dark:group-hover:text-white">
                            {item}
                          </span>
                          <button
                            type="button"
                            class="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-300 transition-colors hover:bg-black/5 hover:text-gray-600 dark:text-white/30 dark:hover:bg-white/10 dark:hover:text-white/70"
                            on:click|stopPropagation={() =>
                              startEditingTag("allow", i, item)}
                            aria-label={item}
                          >
                            <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2">
                              <path stroke-linecap="round" stroke-linejoin="round" d="m16.862 4.487 1.687-1.688a1.875 1.875 0 1 1 2.652 2.652L8.25 18.402 4.5 19.5l1.098-3.75L16.862 4.487Z" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            class="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-300 transition-colors hover:bg-rose-50 hover:text-rose-500 dark:text-white/30 dark:hover:bg-rose-500/20 dark:hover:text-rose-400"
                            on:click|stopPropagation={() => removeTag("allow", i)}
                            aria-label={t("remove_tag")}
                          >
                            <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                              <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
                            </svg>
                          </button>
                        </div>
                      {/if}
                    {/each}
                    {#if editingTag?.mode !== "allow"}
                      <input
                        id="allowlist-input"
                        class="min-w-[96px] flex-1 bg-transparent px-1 py-1 text-xs font-mono font-medium text-gray-700 outline-none placeholder:text-gray-400/70 dark:text-white/80 dark:placeholder:text-white/30"
                        placeholder={t("yt_member_allowlist_placeholder")}
                        disabled={!globalEnabled || !ytMemberBlock}
                        bind:value={newAllowItem}
                        on:keydown={(e) => handleTagKeyDown(e, "allow")}
                        on:paste={(e) => handleTagPaste(e, "allow")}
                        on:blur={() => addTags("allow", newAllowItem)}
                        spellcheck="false"
                      />
                    {/if}
                  </div>
                </div>
              {/if}
            </div>
          </AccordionItem>
        </SectionCard>

        <!-- SECTION: BILIBILI -->
        <SectionCard
          title="Bilibili"
          iconColor="cyan"
          density="main"
          isOpen={sectionOpen["bilibili"]}
          enabled={globalEnabled}
          onToggle={() => toggleSection("bilibili")}
        >
          <AccordionItem
            title={t("bb_subtitle")}
            desc={t("bb_subtitle_desc")}
            iconColor="cyan"
            density="main"
            isOpen={bbSubtitleOpen}
            masterChecked={bbSubtitleEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (bbSubtitleOpen = !bbSubtitleOpen)}
            onToggleMaster={() =>
              globalEnabled && (bbSubtitleEnabled = !bbSubtitleEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M8 10h8M8 14h5m6 5-3.5-3.5H7a2 2 0 01-2-2V7a2 2 0 012-2h10a2 2 0 012 2v6.5a2 2 0 01-2 2H16.5L13 19z"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <div class="settings-segmented settings-segmented-2">
                  <button
                    type="button"
                    class={`settings-segment ${bbSubtitleTargetMode === "all" ? "settings-segment-active-cyan" : ""}`}
                    disabled={!globalEnabled || !bbSubtitleEnabled}
                    on:click={() =>
                      globalEnabled &&
                      bbSubtitleEnabled &&
                      (bbSubtitleTargetMode = "all")}
                  >
                    {t("bb_subtitle_scope_all")}
                  </button>
                  <button
                    type="button"
                    class={`settings-segment ${bbSubtitleTargetMode === "allowlist" ? "settings-segment-active-cyan" : ""}`}
                    disabled={!globalEnabled || !bbSubtitleEnabled}
                    on:click={() =>
                      globalEnabled &&
                      bbSubtitleEnabled &&
                      (bbSubtitleTargetMode = "allowlist")}
                  >
                    {t("bb_subtitle_scope_allowlist")}
                  </button>
                </div>
              </div>

              {#if bbSubtitleTargetMode === "allowlist"}
                <div class="settings-panel">
                  <div class="settings-panel-header relative z-20">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <span class="settings-panel-title">
                        {t("bb_subtitle_targets")}
                      </span>

                      <div class="relative flex shrink-0 items-center">
                        <button
                          type="button"
                          aria-controls="bb-subtitle-targets-tooltip"
                          aria-expanded={bbSubtitleTargetsTooltipOpen}
                          class="relative z-50 flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-black/5 text-[10px] font-bold text-gray-400 outline-none transition-colors hover:bg-black/10 hover:text-gray-600 focus:bg-cyan-500/10 focus:text-cyan-600 dark:bg-white/10 dark:text-white/40 dark:hover:bg-white/20 dark:hover:text-white/70 dark:focus:bg-cyan-500/20 dark:focus:text-cyan-300"
                          on:click|stopPropagation={toggleBilibiliSubtitleTargetsTooltip}
                        >
                          ?
                        </button>

                        {#if bbSubtitleTargetsTooltipOpen}
                          <div
                            id="bb-subtitle-targets-tooltip"
                            role="tooltip"
                            class="absolute left-1/2 top-full z-50 mt-2 w-[220px] -translate-x-1/2 rounded-xl border border-black/5 bg-white/90 p-2.5 text-[10.5px] leading-relaxed text-gray-600 shadow-[0_8px_30px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-[#2A2D35]/95 dark:text-white/70"
                            in:fly|local={{ y: 6, duration: 180, opacity: 0.35, easing: quintOut }}
                            out:fade|local={{ duration: 120 }}
                          >
                            {t("bb_subtitle_targets_desc")}
                          </div>

                          <button
                            type="button"
                            class="fixed inset-0 z-40 m-0 cursor-default border-0 bg-transparent p-0"
                            aria-label={t("bb_subtitle_targets_desc")}
                            on:click={closeBilibiliSubtitleTargetsTooltip}
                          ></button>
                        {/if}
                      </div>
                    </div>
                    <span class="settings-status-pill border-black/5 bg-black/[0.03] text-gray-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/50">
                      {bbSubtitleTargetsList.length}
                    </span>
                  </div>

                  <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                  <div
                    class="settings-token-box no-scrollbar flex flex-wrap gap-1.5 cursor-text {bbSubtitleTargetsList.length ===
                    0
                      ? 'items-start'
                      : 'items-center'}"
                    on:click={(event) => {
                      if (event.target === event.currentTarget) {
                        focusBilibiliSubtitleDraftInput();
                      }
                    }}
                  >
                    {#each bbSubtitleTargetsList as item}
                      <div class="flex max-w-full flex-shrink-0 cursor-default items-center gap-1.5 rounded-lg border border-black/5 bg-white/65 py-1 pl-2.5 pr-1 text-xs text-gray-700 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-all hover:border-cyan-400/30 hover:bg-white dark:border-white/10 dark:bg-black/20 dark:text-white/80 dark:hover:bg-black/40">
                        <span class="truncate font-mono group-hover:text-black dark:group-hover:text-white transition-colors">{item}</span>
                        <button
                          type="button"
                          class="text-gray-300 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/20 dark:text-white/30 dark:hover:text-rose-400 transition-colors ml-0.5 p-0.5 rounded-full inline-flex items-center justify-center h-5 w-5"
                          on:click={() => removeBilibiliSubtitleTarget(item)}
                          title={t("remove_tag")}
                        >
                          <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
                          </svg>
                        </button>
                      </div>
                    {/each}

                    <input
                      id="bb-subtitle-targets-input"
                      bind:this={bbSubtitleDraftInputRef}
                      class="flex-1 min-w-[96px] bg-transparent outline-none text-xs font-mono text-gray-700 dark:text-white/80 placeholder:text-gray-400/70 dark:placeholder:text-white/30 py-1 font-medium px-1"
                      placeholder={t("bb_subtitle_targets_placeholder")}
                      disabled={!globalEnabled || !bbSubtitleEnabled}
                      bind:value={bbSubtitleDraftText}
                      on:keydown={handleBilibiliSubtitleDraftKeyDown}
                      on:paste={handleBilibiliSubtitleDraftPaste}
                      on:blur={commitBilibiliSubtitleDraft}
                      spellcheck="false"
                    />
                  </div>
                  
                  <div class="mt-2 flex items-center justify-between gap-2">
                    <button
                      type="button"
                      class="settings-button settings-button-cyan shrink-0"
                      disabled={!globalEnabled || !bbSubtitleEnabled || bbSubtitleAddCurrentPending}
                      on:click={addCurrentBilibiliUploaderToAllowlist}
                    >
                      <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                      </svg>
                      {bbSubtitleAddCurrentPending ? t("bb_subtitle_add_current_loading") : t("bb_subtitle_add_current")}
                    </button>

                    {#if bbSubtitleAddCurrentStatus}
                      <span class={`settings-status-pill ${getBilibiliSubtitleStatusClass()}`}>
                        {bbSubtitleAddCurrentStatus}
                      </span>
                    {/if}
                  </div>
                </div>
              {/if}
            </div>
          </AccordionItem>

          <AccordionItem
            title={t("bb_quality")}
            desc={t("bb_quality_desc")}
            iconColor="cyan"
            density="main"
            isOpen={bbQualityOpen}
            masterChecked={bbQualityEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (bbQualityOpen = !bbQualityOpen)}
            onToggleMaster={() =>
              globalEnabled && (bbQualityEnabled = !bbQualityEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M4 7h16M4 12h10M4 17h7"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <div class="settings-grid">
                  <label class="settings-field">
                    <div class="setting-line mb-2">
                      <span class="setting-label">{t("bb_quality_default_quality")}</span>
                    </div>
                    <select
                      class="settings-select settings-select-cyan"
                      disabled={!globalEnabled || !bbQualityEnabled}
                      bind:value={bbQualityDefaultQn}
                    >
                      {#each BILIBILI_QUALITY_OPTIONS as option}
                        <option value={option.value}>{option.label}</option>
                      {/each}
                    </select>
                  </label>

                  <label class="settings-field">
                    <div class="setting-line mb-2">
                      <span class="setting-label">{t("bb_quality_target")}</span>
                    </div>
                    <select
                      class="settings-select settings-select-cyan"
                      disabled={!globalEnabled || !bbQualityEnabled}
                      bind:value={bbQualityTargetQn}
                    >
                      {#each BILIBILI_QUALITY_OPTIONS as option}
                        <option value={option.value}>{option.label}</option>
                      {/each}
                    </select>
                  </label>
                </div>
              </div>

              <div class="settings-panel">
                <div class="settings-panel-header relative z-20">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="settings-panel-title">
                      {t("bb_quality_blocked")}
                    </span>
                  </div>
                  <span class="settings-status-pill border-black/5 bg-black/[0.03] text-gray-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/50">
                    {bbQualityBlockedQns.length}
                  </span>
                </div>

                <p class="mb-1.5 text-[9px] leading-tight text-gray-400 dark:text-white/30">
                  {t("bb_quality_blocked_desc")}
                </p>

                <div class="flex flex-wrap gap-1.5">
                  {#each BILIBILI_QUALITY_OPTIONS as option (option.value)}
                    <button
                      type="button"
                      aria-pressed={bbQualityBlockedQns.includes(option.value)}
                      class={`settings-segment ${bbQualityBlockedQns.includes(option.value) ? "settings-segment-active-cyan" : ""}`}
                      disabled={!globalEnabled || !bbQualityEnabled}
                      on:click={() => toggleBilibiliBlockedQuality(option.value)}
                    >
                      {option.label}
                    </button>
                  {/each}
                </div>
              </div>

              <div class="settings-panel">
                <div class="settings-panel-header relative z-20">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <span class="settings-panel-title">
                      {t("bb_quality_targets")}
                    </span>

                    <div class="relative flex shrink-0 items-center">
                      <button
                        type="button"
                        aria-controls="bb-quality-targets-tooltip"
                        aria-expanded={bbQualityTargetsTooltipOpen}
                        class="relative z-50 flex h-[14px] w-[14px] shrink-0 items-center justify-center rounded-full bg-black/5 text-[10px] font-bold text-gray-400 outline-none transition-colors hover:bg-black/10 hover:text-gray-600 focus:bg-cyan-500/10 focus:text-cyan-600 dark:bg-white/10 dark:text-white/40 dark:hover:bg-white/20 dark:hover:text-white/70 dark:focus:bg-cyan-500/20 dark:focus:text-cyan-300"
                        on:click|stopPropagation={toggleBilibiliQualityTargetsTooltip}
                      >
                        ?
                      </button>

                      {#if bbQualityTargetsTooltipOpen}
                        <div
                          id="bb-quality-targets-tooltip"
                          role="tooltip"
                          class="absolute left-1/2 top-full z-50 mt-2 w-[220px] -translate-x-1/2 rounded-xl border border-black/5 bg-white/90 p-2.5 text-[10.5px] leading-relaxed text-gray-600 shadow-[0_8px_30px_rgba(0,0,0,0.12)] backdrop-blur-xl dark:border-white/10 dark:bg-[#2A2D35]/95 dark:text-white/70"
                          in:fly|local={{ y: 6, duration: 180, opacity: 0.35, easing: quintOut }}
                          out:fade|local={{ duration: 120 }}
                        >
                          {t("bb_quality_targets_desc")}
                        </div>

                        <button
                          type="button"
                          class="fixed inset-0 z-40 m-0 cursor-default border-0 bg-transparent p-0"
                          aria-label={t("bb_quality_targets_desc")}
                          on:click={closeBilibiliQualityTargetsTooltip}
                        ></button>
                      {/if}
                    </div>
                  </div>
                  <span class="settings-status-pill border-black/5 bg-black/[0.03] text-gray-500 dark:border-white/10 dark:bg-white/[0.04] dark:text-white/50">
                    {bbQualityTargetsList.length}
                  </span>
                </div>

                <!-- svelte-ignore a11y-click-events-have-key-events a11y-no-static-element-interactions -->
                <div
                  class="settings-token-box no-scrollbar flex flex-wrap gap-1.5 cursor-text {bbQualityTargetsList.length === 0 ? 'items-start' : 'items-center'}"
                  on:click={(event) => {
                    if (event.target === event.currentTarget) {
                      focusBilibiliQualityDraftInput();
                    }
                  }}
                >
                  {#each bbQualityTargetsList as item}
                    <div class="flex max-w-full flex-shrink-0 cursor-default items-center gap-1.5 rounded-lg border border-black/5 bg-white/65 py-1 pl-2.5 pr-1 text-xs text-gray-700 shadow-[0_1px_3px_rgba(0,0,0,0.03)] transition-all hover:border-cyan-400/30 hover:bg-white dark:border-white/10 dark:bg-black/20 dark:text-white/80 dark:hover:bg-black/40">
                      <span class="truncate font-mono group-hover:text-black dark:group-hover:text-white transition-colors">{item}</span>
                      <button
                        type="button"
                        class="text-gray-300 hover:text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-500/20 dark:text-white/30 dark:hover:text-rose-400 transition-colors ml-0.5 p-0.5 rounded-full inline-flex items-center justify-center h-5 w-5"
                        on:click={() => removeBilibiliQualityTarget(item)}
                        title={t("remove_tag")}
                      >
                        <svg class="h-3 w-3" fill="none" stroke="currentColor" viewBox="0 0 24 24" stroke-width="2.5">
                          <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12"/>
                        </svg>
                      </button>
                    </div>
                  {/each}

                  <input
                    id="bb-quality-targets-input"
                    bind:this={bbQualityDraftInputRef}
                    class="flex-1 min-w-[96px] bg-transparent outline-none text-xs font-mono text-gray-700 dark:text-white/80 placeholder:text-gray-400/70 dark:placeholder:text-white/30 py-1 font-medium px-1"
                    placeholder={t("bb_quality_targets_placeholder")}
                    disabled={!globalEnabled || !bbQualityEnabled}
                    bind:value={bbQualityDraftText}
                    on:keydown={handleBilibiliQualityDraftKeyDown}
                    on:paste={handleBilibiliQualityDraftPaste}
                    on:blur={commitBilibiliQualityDraft}
                    spellcheck="false"
                  />
                </div>

                <div class="mt-2 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    class="settings-button settings-button-cyan shrink-0"
                    disabled={!globalEnabled || !bbQualityEnabled || bbQualityAddCurrentPending}
                    on:click={addCurrentBilibiliUploaderToQualityTargets}
                  >
                    <svg class="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
                    </svg>
                    {bbQualityAddCurrentPending ? t("bb_quality_add_current_loading") : t("bb_quality_add_current")}
                  </button>

                  {#if bbQualityAddCurrentStatus}
                    <span class={`settings-status-pill ${getBilibiliQualityStatusClass()}`}>
                      {bbQualityAddCurrentStatus}
                    </span>
                  {/if}
                </div>
              </div>
            </div>
          </AccordionItem>

          <!-- Block Space Scrolling -->
          <ToggleItem
            title={t("bb_block_space")}
            desc={t("bb_block_space_desc")}
            checked={bbBlockSpace}
            iconColor="cyan"
            density="main"
            disabled={!globalEnabled}
            onClick={() => globalEnabled && (bbBlockSpace = !bbBlockSpace)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M18.364 18.364A9 9 0 005.636 5.636m12.728 12.728A9 9 0 015.636 5.636m12.728 12.728L5.636 5.636"
                /></svg
              >
            </div>
          </ToggleItem>

          <!-- Bilibili Bottom Progress -->
          <AccordionItem
            title={t("bb_bottom_progress")}
            desc={t("bb_bottom_progress_desc")}
            iconColor="cyan"
            density="main"
            isOpen={bbBottomProgressOpen}
            masterChecked={bbBottomProgressEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (bbBottomProgressOpen = !bbBottomProgressOpen)}
            onToggleMaster={() =>
              globalEnabled &&
              (bbBottomProgressEnabled = !bbBottomProgressEnabled)}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M5 3v18M5 12h14m0 0-3-3m3 3-3 3"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-2">
              <div class="settings-panel">
                <label class="settings-field settings-field-wide block">
                  <div class="setting-line">
                    <span class="setting-label">{t("bb_bottom_progress_height")}</span>
                    <span class="setting-value">{bbBottomProgressHeight}px</span>
                  </div>
                  <div class="settings-progress-preview mt-2">
                    <div class="settings-progress-frame">
                      <div
                        class="settings-progress-track"
                        style={`height: ${bbBottomProgressHeight}px`}
                      >
                        <div class="settings-progress-fill settings-progress-fill-bilibili"></div>
                      </div>
                    </div>
                  </div>
                  <input
                    type="range"
                    min="1"
                    max="20"
                    step="1"
                    value={bbBottomProgressHeight}
                    style={`--vb-bb-range-fill: ${(
                      ((bbBottomProgressHeight - 1) / 19) *
                      100
                    ).toFixed(1)}%`}
                    class="settings-range settings-range-bilibili disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!globalEnabled || !bbBottomProgressEnabled}
                    on:input={(event) =>
                      (bbBottomProgressHeight = clampNumber(
                        readInputNumber(event, bbBottomProgressHeight),
                        1,
                        20,
                      ))}
                  />
                </label>
              </div>
            </div>
          </AccordionItem>

          <!-- CDN Switcher -->
          <AccordionItem
            title={t("bb_cdn_title")}
            desc={t("bb_cdn_desc")}
            iconColor="cyan"
            density="main"
            isOpen={bbCdnOpen}
            masterChecked={bbCdnEnabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (bbCdnOpen = !bbCdnOpen)}
            onToggleMaster={() => {
              if (!globalEnabled) return;
              bbCdnEnabled = !bbCdnEnabled;
              // CDN switcher is mutually exclusive with Thread Ripper / No P2P.
              if (bbCdnEnabled) {
                bbThreadRipper = { ...bbThreadRipper, enabled: false };
                bbNoP2p = { ...bbNoP2p, enabled: false };
              }
            }}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                ><path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z"
                /></svg
              >
            </div>
            <div slot="content" class="space-y-3 px-1">
              <!-- CDN Node Selector (Pill w/ Separator) -->
              <div
                class="py-1.5 border-b border-black/[0.03] dark:border-white/[0.03] flex items-center justify-between px-0.5 gap-3"
              >
                <span
                  class="text-[11px] text-gray-500 dark:text-white/40 font-medium tracking-wide shrink-0"
                >
                  {t("bb_cdn_node")}
                </span>

                <button
                  class="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-black/[0.03] dark:bg-white/[0.03] border border-black/5 dark:border-white/5 hover:bg-cyan-500/5 hover:border-cyan-500/20 dark:hover:bg-cyan-500/10 dark:hover:border-cyan-500/30 transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed group shadow-[0_1px_2px_rgba(0,0,0,0.02)] min-w-0"
                  disabled={!globalEnabled || !bbCdnEnabled}
                  on:click={() => navigate("bb-cdn-settings")}
                >
                  <span
                    class="text-[11px] font-medium text-gray-700 dark:text-white/90 group-hover:text-cyan-600 dark:group-hover:text-cyan-400 transition-colors truncate"
                  >
                    {bbCdnNode
                      ? CDN_NODES.find((n) => n.host === bbCdnNode)?.label ||
                        bbCdnNode
                      : t("bb_cdn_default")}
                  </span>
                  <svg
                    class="w-3.5 h-3.5 text-gray-400 group-hover:text-cyan-500 group-hover:translate-x-0.5 transition-all shrink-0 ml-0.5"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      stroke-width="2.5"
                      d="M9 5l7 7-7 7"
                    />
                  </svg>
                </button>
              </div>

              <!-- Bangumi Enhanced Mode (Full Row Clickable) -->
              <button
                class="w-full flex items-center justify-between py-2 px-0.5 text-left outline-none rounded-lg group active:bg-black/5 dark:active:bg-white/5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={!globalEnabled || !bbCdnEnabled}
                on:click={() =>
                  globalEnabled &&
                  bbCdnEnabled &&
                  (bbCdnBangumi = !bbCdnBangumi)}
              >
                <div class="flex-1 min-w-0 pr-2">
                  <span
                    class="text-[11px] text-gray-600 dark:text-white/60 font-medium group-active:text-gray-800 dark:group-active:text-white/80 transition-colors"
                  >
                    {t("bb_cdn_bangumi")}
                  </span>
                  <p
                    class="text-[9px] text-gray-400 dark:text-white/30 mt-0.5 leading-tight group-active:text-gray-500 dark:group-active:text-white/50 transition-colors"
                  >
                    {t("bb_cdn_bangumi_desc")}
                  </p>
                </div>
                <!-- Prevent internal label captures by disabling pointer events on the switch -->
                <div
                  class="relative inline-flex items-center ml-2 shrink-0 pointer-events-none"
                >
                  <input
                    type="checkbox"
                    class="sr-only peer"
                    checked={bbCdnBangumi}
                    readOnly
                  />
                  <div
                    class="w-8 h-[18px] bg-black/10 dark:bg-white/10 rounded-full peer peer-checked:bg-cyan-500 transition-all after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-[14px] after:w-[14px] after:transition-all peer-checked:after:translate-x-[14px]"
                  ></div>
                </div>
              </button>
            </div></AccordionItem
          >

          <!-- Thread Ripper / No P2P (mutually exclusive with CDN switcher) -->
          <AccordionItem
            title={t("bb_thread_ripper_title")}
            desc={t("bb_thread_ripper_desc")}
            iconColor="cyan"
            density="main"
            isOpen={bbThreadRipperOpen}
            masterChecked={bbThreadRipper.enabled}
            disabled={!globalEnabled}
            onToggleOpen={() => (bbThreadRipperOpen = !bbThreadRipperOpen)}
            onToggleMaster={toggleBilibiliThreadRipper}
          >
            <div
              slot="icon"
              class="w-full h-full flex items-center justify-center"
            >
              <svg
                class="w-4 h-4"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M9 3v2m6-2v2M9 19v2m6-2v2M5 9H3m2 6H3m18-6h-2m2 6h-2M7 19h10a2 2 0 002-2V7a2 2 0 00-2-2H7a2 2 0 00-2 2v10a2 2 0 002 2zM9 9h6v6H9z"
                />
              </svg>
            </div>
            <div slot="content" class="space-y-0.5">
              <!-- Delivery Region Preference -->
              <div
                class="flex items-center justify-between gap-3 py-1.5 px-0.5 border-b border-black/[0.03] dark:border-white/[0.03]"
              >
                <span
                  class="text-[11px] text-gray-500 dark:text-white/40 font-medium tracking-wide shrink-0"
                >
                  {t("bb_thread_ripper_region_title")}
                </span>
                <select
                  class="settings-select settings-select-cyan w-auto max-w-[170px] shrink-0 min-h-0 py-0.5 text-[11px]"
                  disabled={!globalEnabled || !bbThreadRipper.enabled}
                  aria-label={t("bb_thread_ripper_region_title")}
                  value={bbThreadRipper.region}
                  on:change={(event) =>
                    updateBilibiliThreadRipperRegion(readTextValue(event))}
                >
                  <option value="auto"
                    >{t("bb_thread_ripper_region_auto")}</option
                  >
                  <option value="mainland"
                    >{t("bb_thread_ripper_region_mainland")}</option
                  >
                  <option value="overseas"
                    >{t("bb_thread_ripper_region_overseas")}</option
                  >
                </select>
              </div>

              <!-- No P2P Toggle (Full Row Clickable) -->
              <button
                type="button"
                class="w-full flex items-center justify-between py-2 px-0.5 text-left outline-none rounded-lg group active:bg-black/5 dark:active:bg-white/5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                disabled={!globalEnabled}
                aria-label={t("bb_no_p2p_enable")}
                title={t("bb_no_p2p_enable")}
                on:click={() => globalEnabled && toggleBilibiliNoP2p()}
              >
                <div class="flex-1 min-w-0 pr-2">
                  <span
                    class="text-[11px] text-gray-600 dark:text-white/60 font-medium group-active:text-gray-800 dark:group-active:text-white/80 transition-colors"
                  >
                    {t("bb_no_p2p_title")}
                  </span>
                  <p
                    class="text-[9px] text-gray-400 dark:text-white/30 mt-0.5 leading-tight group-active:text-gray-500 dark:group-active:text-white/50 transition-colors"
                  >
                    {t("bb_no_p2p_desc")}
                  </p>
                </div>
                <!-- Prevent internal label captures by disabling pointer events on the switch -->
                <div
                  class="relative inline-flex items-center ml-2 shrink-0 pointer-events-none"
                >
                  <input
                    type="checkbox"
                    class="sr-only peer"
                    checked={bbNoP2p.enabled}
                    readOnly
                  />
                  <div
                    class="w-8 h-[18px] bg-black/10 dark:bg-white/10 rounded-full peer peer-checked:bg-cyan-500 transition-all after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-[14px] after:w-[14px] after:transition-all peer-checked:after:translate-x-[14px]"
                  ></div>
                </div>
              </button>

              <!-- Mutual Exclusivity Hint -->
              <div class="flex items-start gap-1.5 px-0.5 pb-1 pt-0.5">
                <svg
                  class="w-3 h-3 mt-[1px] shrink-0 text-gray-400 dark:text-white/30"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path
                    stroke-linecap="round"
                    stroke-linejoin="round"
                    stroke-width="2"
                    d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                <p class="text-[9px] leading-snug text-gray-400 dark:text-white/30">
                  {t("bb_thread_ripper_exclusive_hint")}
                </p>
              </div>
            </div>
          </AccordionItem>
        </SectionCard>
        <div
          class="popup-main-inline-footer relative z-10 flex shrink-0 items-center justify-center gap-1.5"
          style="min-height: var(--popup-main-footer-height);"
        >

        <!-- Centered Project Links -->
        <div class="flex items-center gap-1.5">
          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            class="inline-flex items-center justify-center w-4 h-4 text-gray-400 dark:text-white/30 hover:text-gray-600 dark:hover:text-white/50 transition-colors cursor-pointer"
            title={t("github_repo")}
            aria-label={t("github_repo")}
          >
            <svg
              class="w-3.5 h-3.5"
              viewBox="0 0 16 16"
              fill="currentColor"
              aria-hidden="true"
            >
              <path
                d="M8 0C3.58 0 0 3.58 0 8a8 8 0 0 0 5.47 7.59c.4.07.55-.17.55-.38
                0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13
                -.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07
                -.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08
                -.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.65 7.65 0 0 1 4 0c1.53-1.04
                2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87
                3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55
                .38A8 8 0 0 0 16 8c0-4.42-3.58-8-8-8Z"
              />
            </svg>
          </a>

          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            class="text-[10px] text-gray-400 dark:text-white/30 font-medium tracking-wide hover:text-gray-600 dark:hover:text-white/50 transition-colors cursor-pointer"
            title={t("github_releases")}
            aria-label={t("github_releases")}
          >
            v{manifestVersion}
          </a>
        </div>

        </div>
      </div>
    </div>
  {:else if currentView === "h5-settings"}
    <div
      class="absolute inset-0 flex flex-col z-20"
      in:fly={{ x: 20, duration: 400, opacity: 0, easing: quintOut }}
      out:fly={{ x: 20, duration: 300, opacity: 0, easing: quintOut }}
    >
      <H5Settings on:back={() => (currentView = "main")} {language} />
    </div>
  {:else if currentView === "ap-settings"}
    <div
      class="absolute inset-0 flex flex-col z-20"
      in:fly={{ x: 20, duration: 400, opacity: 0, easing: quintOut }}
      out:fly={{ x: 20, duration: 300, opacity: 0, easing: quintOut }}
    >
      <AutoPauseSettings on:back={() => (currentView = "main")} {language} />
    </div>
  {:else if currentView === "bb-cdn-settings"}
    <div
      class="absolute inset-0 flex flex-col z-20"
      in:fly={{ x: 20, duration: 400, opacity: 0, easing: quintOut }}
      out:fly={{ x: 20, duration: 300, opacity: 0, easing: quintOut }}
    >
      <CdnSettings
        on:back={() => (currentView = "main")}
        on:update={handleBilibiliCdnNodeUpdate}
        on:speedtest={startBilibiliSpeedTest}
        on:abortspeedtest={abortBilibiliSpeedTest}
        {language}
        {globalEnabled}
        {bbCdnEnabled}
        {bbCdnNode}
        {bbCdnTesting}
        {bbCdnSpeedResults}
        bind:speedTestIncludeOverseas={bbCdnTestIncludeOverseas}
        bind:speedTestAutoSelectBest={bbCdnTestAutoSelectBest}
        bind:speedTestSortBySpeed={bbCdnTestSortBySpeed}
        bind:speedTestSampleSizeMiB={bbCdnTestSampleSizeMiB}
        bind:speedTestTimeoutSeconds={bbCdnTestTimeoutSeconds}
      />
    </div>
  {/if}
</main>
