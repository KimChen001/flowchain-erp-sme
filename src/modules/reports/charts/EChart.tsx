import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import type { ECElementEvent, ECharts, EChartsCoreOption } from "echarts/core";
import { chartChange } from "./chartChange";
import { echarts } from "./echarts";

export type EChartHandle = { instance: () => ECharts | null };

type EChartProps = { option: EChartsCoreOption; height: number; language: string; label: string; onClick?: (event: ECElementEvent) => void; /** Whether a click on this mark does something; without it, no mark takes a click. */ clickable?: (event: ECElementEvent) => boolean };

// One ECharts instance per mounted chart. It follows its container's size and
// moves to a new option's figures (chartChange.ts), so a filtered report never
// keeps series from the previous one.
export const EChart = forwardRef<EChartHandle, EChartProps>(function EChart({ option, height, language, label, onClick, clickable }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<ECharts | null>(null);
  const drawn = useRef<EChartsCoreOption | null>(null);
  const click = useRef(onClick);
  click.current = onClick;
  const answers = useRef(clickable);
  answers.current = clickable;
  useImperativeHandle(ref, () => ({ instance: () => chart.current }), []);
  useEffect(() => {
    if (!host.current) return;
    const instance = echarts.init(host.current, null, { renderer: "svg", locale: language === "zh-CN" ? "ZH" : "EN" });
    chart.current = instance;
    drawn.current = null;
    instance.on("click", event => click.current?.(event as ECElementEvent));
    // ECharts shows a hand over every mark. A mark that does nothing on a click
    // keeps the arrow.
    instance.on("mousemove", event => { if ((event as ECElementEvent).componentType === "series" && !answers.current?.(event as ECElementEvent)) instance.getZr().setCursorStyle("default"); });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => instance.resize());
    observer?.observe(host.current);
    return () => { observer?.disconnect(); instance.dispose(); chart.current = null; };
  }, [language]);
  // chartChange copies the option: ECharts takes "media" off the object it is
  // given, and the same option may be set again after a resize or language change.
  useEffect(() => {
    if (!chart.current) return;
    const { option: next, settings } = chartChange(option, drawn.current);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    chart.current.setOption(still ? { ...next, animation: false } : next, settings);
    drawn.current = option;
  }, [option, language]);
  return <div ref={host} role="img" aria-label={label} style={{ height, width: "100%" }} />;
});
