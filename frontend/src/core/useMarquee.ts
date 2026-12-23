import { useEffect, useRef, useState } from 'react';

/** 滚动速度：0.024 px/ms ≈ 24px/秒（与桌面工具 ESD-CONFIG 大屏一致） */
const SPEED = 0.024;

/**
 * 底部列表自动跑马灯（对齐桌面工具 `tables.js` 的 `initTableAutoScroll`）：
 *
 * - 内容超出一屏时，把数据行**再复制一份**拼在真实行后面，滚到真实内容末尾时
 *   用 `scrollTop -= 原内容高度` 回绕，画面无缝衔接、看不到"跳回顶部"。
 * - 用 rAF 按时间增量推进，`scrollTop` 只能取整，所以做亚像素累计（acc），
 *   否则每帧 +0.4px 会被取整成 0，看起来完全不动。
 * - 鼠标移入暂停，方便现场手动看某一行；移出恢复。
 */
export function useMarquee() {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);
  const hoverRef = useRef(false);
  const accRef = useRef(0);
  const [loop, setLoop] = useState(false);

  /**
   * 自适应行高：先按「可视高 - 表头」把现有行**平分**出每行高度，写进 CSS 变量 `--row-h`
   * （字号跟着行高走，限制在 17~26px / 10~13px 之间），让 6~9 行这类常见点位量一次铺满、
   * 不出滚动条；只有行数多到按最小行高也放不下时，才退回跑马灯滚动。
   */
  useEffect(() => {
    const box = boxRef.current;
    const body = bodyRef.current;
    if (!box || !body) return;
    const measure = () => {
      const head = box.querySelector('thead');
      const headH = head ? head.getBoundingClientRect().height : 26;
      // 真实数据行数；只有一行「暂无…」空态占位时算 0 行：不参与平分、也不该触发跑马灯（否则空态被复制成两条）
      const dataRows = body.querySelector('td.tbl-empty') ? 0 : body.querySelectorAll('tr').length;
      const rows = dataRows || 1;
      // 留 2px 余量，避免亚像素误差把最后一行压出 1px 触发滚动
      const avail = Math.max(0, box.clientHeight - headH - 2);
      const fit = avail > 0 ? avail / rows : 0;
      const rowH = Math.max(17, Math.min(26, fit || 24));
      box.style.setProperty('--row-h', `${rowH.toFixed(1)}px`);
      // 写变量后读一次 scrollHeight，确保拿到的是新行高下的真实高度
      // 没有数据行时不复制滚动副本：否则空态提示会被复制成两条
      setLoop(dataRows > 0 && body.scrollHeight > box.clientHeight + 2);
    };
    measure();
    // box 高度变化（窗口/版面变化）+ table 高度变化（行数增减）都要重算；
    // tbody 属表格内部盒子，Chrome 对它的 ResizeObserver 回调不可靠，所以监听 table 本身，
    // 再用 MutationObserver 兜住「行被整批替换但 table 高度恰好没变」的情况
    const table = box.querySelector('table');
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    if (table) ro.observe(table);
    const mo = new MutationObserver(measure);
    mo.observe(body, { childList: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, []);

  useEffect(() => {
    const box = boxRef.current;
    const body = bodyRef.current;
    if (!box || !body) return;
    if (!loop) {
      box.scrollTop = 0;
      accRef.current = 0;
      return;
    }
    let raf = 0;
    let last = 0;
    const step = (ts: number) => {
      if (!last) last = ts;
      const dt = Math.min(100, ts - last); // 切走标签页再回来时 dt 会很大，压到 100ms 防跳
      last = ts;
      const wrapAt = body.offsetHeight;
      const max = box.scrollHeight - box.clientHeight;
      if (!hoverRef.current && wrapAt > 0 && max > 0) {
        if (box.scrollTop >= wrapAt) {
          box.scrollTop -= wrapAt;
          accRef.current = 0;
        } else {
          accRef.current += dt * SPEED;
          const add = Math.floor(accRef.current);
          if (add > 0) {
            accRef.current -= add;
            box.scrollTop = Math.min(max, box.scrollTop + add);
          }
        }
      }
      raf = window.requestAnimationFrame(step);
    };
    raf = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(raf);
  }, [loop]);

  const onMouseEnter = () => { hoverRef.current = true; accRef.current = 0; };
  const onMouseLeave = () => { hoverRef.current = false; accRef.current = 0; };

  return { boxRef, bodyRef, loop, onMouseEnter, onMouseLeave };
}
