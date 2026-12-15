import React, { useLayoutEffect, useRef } from "react";
import { createRoot } from "react-dom/client";

function FolderTabs({ panel, tabs, active }) {
  const rail = useRef(null);
  const lens = useRef(null);
  const timer = useRef(null);
  const held = useRef(null);
  function cancel() {
    clearTimeout(timer.current);
  }
  useLayoutEffect(() => {
    const node = rail.current;
    node.scrollLeft = panel._folderScrollLeft;
    const wheel = event => {
      if (node.scrollWidth <= node.clientWidth) return;
      event.preventDefault();
      node.scrollLeft += Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    };
    node.addEventListener("wheel", wheel, { passive: false });
    return () => {
      cancel();
      node.removeEventListener("wheel", wheel);
    };
  }, [panel]);
  useLayoutEffect(() => {
    const node = rail.current;
    const button = node.querySelector(".active");
    if (!button) return;
    const position = () => {
      lens.current.style.width = button.offsetWidth + "px";
      lens.current.style.transform = "translateX(" + button.offsetLeft + "px)";
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(node);
    for (const tab of node.children) if (tab !== lens.current) observer.observe(tab);
    return () => observer.disconnect();
  }, [tabs, active]);
  useLayoutEffect(() => {
    const node = rail.current;
    const button = node.querySelector(".active");
    if (!button) return;
    const left = button.offsetLeft;
    const right = left + button.offsetWidth;
    const target = Math.max(right - node.clientWidth, Math.min(left, node.scrollLeft));
    if (target !== node.scrollLeft) {
      node.scrollTo({ left: target, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }
  }, [active]);
  function edit(id) {
    if (id === "all") return;
    const folder = panel._chatFolders.find(item => item.id === id);
    if (folder) panel._openFolderEditor(folder);
    else if (id === "brands") panel._openBrandsEditor();
    else if (id === "people") panel._openPeopleEditor();
    else panel._openFolderSettings();
  }
  return <div className="folder-tab-shell">
    <div className="folder-tab-scroll" ref={rail} onScroll={e => panel._folderScrollLeft = e.currentTarget.scrollLeft}>
      <span className="glass-lens" aria-hidden="true" ref={lens}/>
      {tabs.map(({id, icon, name, unread, system}) => <button key={id} data-folder-id={id}
        aria-pressed={id === active} className={"folder-tab" + (id === active ? " active" : "")}
        onPointerDown={e => {
          cancel();
          held.current = null;
          if (e.button !== 0 || id === "all") return;
          timer.current = setTimeout(() => {
            held.current = id;
            panel.dispatchEvent(new CustomEvent("haptic", {detail: "medium", bubbles: true, composed: true}));
            edit(id);
          }, 550);
        }}
        onPointerCancel={cancel} onPointerUp={cancel} onPointerLeave={cancel}
        onContextMenu={e => {
          e.preventDefault();
          cancel();
          if (held.current !== id) edit(id);
        }}
        onDoubleClick={() => edit(id)}
        onClick={() => {
          if (held.current === id) return;
          panel._selectFolder(id);
        }}>
        {system && icon ? <ha-icon icon={icon} aria-hidden="true"/> : icon}
        {name}
        {unread > 0 && <span className="folder-count" aria-label={String(unread)}>{unread > 99 ? "99+" : unread}</span>}
      </button>)}
      <button className="folder-tab add" id="folder-add" title={panel._t("new_folder")} aria-label={panel._t("new_folder")} onClick={() => panel._openFolderEditor()}><ha-icon icon="mdi:plus" aria-hidden="true"/></button>
    </div>
    <div className="folder-tab-actions">
      <button className="folder-tab add" id="folder-settings" title={panel._t("folder_settings")} aria-label={panel._t("folder_settings")} onClick={() => panel._openFolderSettings()}><ha-icon icon="mdi:cog-outline" aria-hidden="true"/></button>
    </div>
  </div>;
}

export function mountFolders(host, panel) {
  const root = createRoot(host);
  return {
    render: (tabs, active) => root.render(<FolderTabs panel={panel} tabs={tabs} active={active}/>),
    unmount: () => root.unmount(),
  };
}
