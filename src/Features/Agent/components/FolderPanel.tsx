import { useEffect, useRef, useState } from "react";
import { LuArrowLeft, LuChevronRight, LuCloud, LuEllipsis, LuFileText, LuFolderPlus, LuMonitor, LuRefreshCw, LuX } from "react-icons/lu";
import folderIcon from "@images/folder-blue.svg";
import type { CollectionSummary, FolderEntry, FolderListing, FolderLocation, KetchupEAgentAPI, MaruStorageSummary } from "@app-types/Agent.types";

type Props = {
  api: KetchupEAgentAPI;
  workspaceId: string;
  collections: CollectionSummary[];
  error: string | null;
  onAdd: () => void;
  onRemove: (name: string) => Promise<void>;
  onSync: (name: string) => Promise<void>;
};
type Location = FolderLocation & { name: string };
const button = "inline-flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium text-zinc-600 hover:bg-zinc-100 focus-visible:outline-blue-500 dark:text-zinc-300 dark:hover:bg-zinc-800 disabled:opacity-40";
const grid = "grid grid-cols-1 gap-x-2 gap-y-1.5 sm:grid-cols-2";
const heading = "flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100";

type TileProps = {
  name: string;
  folder?: boolean;
  counts?: FolderEntry["counts"];
  status?: FolderEntry["searchStatus"];
  error?: string;
  selected?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

const statusLabels = { searchable: "검색 가능", pending: "분석 대기 중", analyzing: "분석 중", failed: "오류 있음", ignored: "검색 제외" };

function Tile({ name, folder = true, counts, error, status, selected, disabled, onClick }: TileProps) {
  const showCount = counts && status !== "pending" && status !== "analyzing" && status !== "ignored";
  const stateLabel = status && status !== "failed" && !(status === "searchable" && showCount) ? statusLabels[status] : "";
  const failed = counts?.failed ?? 0;
  const failureLabel = failed > 0 ? `오류 ${failed}개` : error || status === "failed" ? "오류 있음" : "";
  const dot = name.lastIndexOf(".");
  const extension = !folder && dot > 0 ? name.slice(dot + 1) : "";
  const surface = selected ? "bg-blue-50 dark:bg-blue-950/70" : "hover:bg-zinc-100 dark:hover:bg-zinc-800";
  return <button type="button" onClick={onClick} disabled={disabled} draggable={false} aria-pressed={selected}
    className={`flex min-w-0 w-full select-none items-center gap-2.5 rounded px-2 py-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-500 disabled:opacity-50 ${folder ? "min-h-11" : "col-span-full min-h-10"} ${surface}`}
    title={folder ? undefined : error ? `${name}\n${error}` : name}>
    {folder
      ? <img src={folderIcon} alt="" draggable={false} className="h-7 w-7 shrink-0" />
      : <LuFileText aria-hidden className="h-5 w-6 shrink-0 text-slate-500 dark:text-slate-300" />}
    <span className="relative min-w-0 flex-1">
      {extension && <span className="sr-only">{name}</span>}
      <span aria-hidden={extension ? true : undefined} title={folder ? name : undefined} className={`text-sm font-medium leading-5 text-zinc-900 dark:text-zinc-100 ${folder ? "line-clamp-2 [overflow-wrap:anywhere]" : "block truncate"}`}>{extension ? name.slice(0, dot) : name}</span>
      {(stateLabel || showCount || failureLabel) && <span className="flex flex-wrap gap-x-2 text-xs leading-4 text-zinc-500 dark:text-zinc-400">
        {stateLabel && <span>{stateLabel}</span>}
        {showCount && <span aria-label={`검색 가능한 문서 ${counts.searchable}개`}>검색 가능 {counts.searchable}개</span>}
        {failureLabel && <span className="text-red-600 dark:text-red-400" aria-label={failed ? `오류 문서 ${failed}개` : undefined}>{failureLabel}</span>}
      </span>}
    </span>
    {extension && <span aria-hidden className="max-w-[25%] shrink-0 truncate rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{extension}</span>}
  </button>;
}

export default function FolderPanel({ api, workspaceId, collections, error, onAdd, onRemove, onSync }: Props) {
  const [storages, setStorages] = useState<MaruStorageSummary[]>([]);
  const [storageError, setStorageError] = useState<string | null>(null);
  const [storageLoading, setStorageLoading] = useState(true);
  const [storageVersion, setStorageVersion] = useState(0);
  const [location, setLocation] = useState<Location | null>(null);
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [selectedFile, setSelectedFile] = useState<FolderEntry | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const actionId = useRef(0);
  const [disconnecting, setDisconnecting] = useState(false);
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const removalLock = useRef(false);

  const toggleFolder = (name: string) => {
    if (removalLock.current) return;
    setSelectedFolders((current) => current.includes(name) ? current.filter((id) => id !== name) : [...current, name]);
  };
  const disconnectSelected = async () => {
    if (removalLock.current) return;
    const names = selectedFolders.filter((name) => collections.some((item) => item.name === name));
    if (!names.length) return;
    removalLock.current = true;
    setRemoving(true);
    setRemoveError(null);
    const failed: string[] = [];
    try {
      for (const name of names) {
        try { await onRemove(name); } catch { failed.push(name); }
      }
      setSelectedFolders(failed);
      if (failed.length) setRemoveError(`${failed.length}개 폴더를 해제하지 못했습니다. 선택된 항목을 다시 확인해 주세요.`);
      else setDisconnecting(false);
    } finally {
      removalLock.current = false;
      setRemoving(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setStorageLoading(true);
    setStorageError(null);
    api.listMaruStorages(workspaceId).then((items) => { if (!cancelled) setStorages(items); })
      .catch(() => { if (!cancelled) setStorageError("공유 저장소를 불러오지 못했습니다. 연결 상태를 확인해 주세요."); })
      .finally(() => { if (!cancelled) setStorageLoading(false); });
    return () => { cancelled = true; };
  }, [api, workspaceId, storageVersion]);

  useEffect(() => {
    let cancelled = false;
    actionId.current += 1;
    setWorking(false);
    setSelectedFile(null);
    setActionError(null);
    setListing(null);
    setBrowseError(null);
    if (location) api.browseFolder(location).then((result) => { if (!cancelled) setListing(result); })
      .catch(() => { if (!cancelled) setBrowseError("폴더를 열지 못했습니다. 경로와 접근 권한을 확인해 주세요."); });
    return () => { cancelled = true; };
  }, [api, location, version]);

  useEffect(() => {
    if (!location || location.kind !== "local") return;
    let cancelled = false;
    let request = 0;
    const unsubscribe = api.onCollectionsChanged(() => {
      const id = ++request;
      void api.browseFolder(location).then((result) => {
        if (!cancelled && id === request) {
          setListing(result);
          setSelectedFile((file) => file ? result.entries.find((entry) => entry.path === file.path) ?? null : null);
        }
      }).catch(() => undefined);
    });
    return () => { cancelled = true; unsubscribe(); };
  }, [api, location]);

  const runAction = async (action: () => Promise<void>) => {
    const id = ++actionId.current;
    setWorking(true);
    setActionError(null);
    try { await action(); }
    catch { if (id === actionId.current) setActionError("작업을 완료하지 못했습니다. 연결 상태와 접근 권한을 확인해 주세요."); }
    finally { if (id === actionId.current) setWorking(false); }
  };
  const collection = location?.kind === "local" ? collections.find((item) => item.name === location.id) : undefined;
  const parts = location?.path.split("/").filter(Boolean) ?? [];
  const analysisStatus = (item: CollectionSummary) => item.analysisStatus === "pending" ? "pending" : item.analysisStatus === "analyzing" || item.syncing ? "analyzing" : undefined;
  const collectionStatus = collection && analysisStatus(collection);
  const searchLabel = (entry: FolderEntry) => {
    if (collection?.retryingFile === entry.path) return "분석 중";
    if (entry.searchStatus === "ignored") return "검색 제외";
    if (entryError(entry)) return "오류";
    return entry.searchStatus ? ({ searchable: "검색 가능", pending: "분석 대기 중", analyzing: "분석 중", failed: "오류", ignored: "검색 제외" }[entry.searchStatus]) : undefined;
  };
  const entryError = (entry: FolderEntry) => collection?.failedFiles
    ?.filter((failure) => failure.path === entry.path || (entry.kind === "directory" && failure.path.startsWith(`${entry.path}/`)))
    .map((failure) => `${failure.path}: ${failure.error}`).join("\n") || undefined;

  if (location) return <section className="flex min-h-0 flex-1 flex-col gap-3 text-zinc-900 dark:text-zinc-100">
    <div className="flex shrink-0 items-start gap-1 border-b border-zinc-200 pb-2 dark:border-zinc-800">
      <button type="button" className={button} onClick={() => setLocation(parts.length ? { ...location, path: parts.slice(0, -1).join("/") } : null)} aria-label="상위 폴더"><LuArrowLeft className="h-4 w-4" /></button>
      <nav aria-label="폴더 경로" className="flex max-h-20 min-w-0 flex-1 flex-wrap items-center overflow-y-auto overscroll-contain text-sm text-zinc-400 [&_button]:max-w-full [&_button]:break-all [&_button]:text-left">
        <button type="button" className={button} onClick={() => setLocation(null)}>문서</button><LuChevronRight aria-hidden className="h-3 w-3" />
        <button type="button" aria-current={!parts.length ? "location" : undefined} className={button} onClick={() => setLocation({ ...location, path: "" })}>{location.name}</button>
        {parts.map((part, index) => <span key={index} className="flex min-w-0 max-w-full items-center"><LuChevronRight aria-hidden className="h-3 w-3 shrink-0" /><button type="button" aria-current={index === parts.length - 1 ? "location" : undefined} className={button} onClick={() => setLocation({ ...location, path: parts.slice(0, index + 1).join("/") })}>{part}</button></span>)}
      </nav>
      <button type="button" className={button} onClick={() => setVersion((value) => value + 1)} aria-label="파일 목록 새로고침"><LuRefreshCw className="h-4 w-4" /></button>
    </div>
    {collection && <div className="flex flex-wrap items-center gap-2 border-b border-[#E4E4E7] pb-3 text-xs dark:border-[#27272A]">
      <span className="min-w-0 flex-1 break-all text-[#71717A]">{collection.path}</span>
      {collectionStatus && <span role="status" className="text-blue-600 dark:text-blue-400">{statusLabels[collectionStatus]}</span>}
      <button type="button" disabled={working || collection.syncing} className={button} onClick={() => void runAction(() => onSync(collection.name))}>{collection.syncing ? "동기화 중…" : "지금 동기화"}</button>
      <button type="button" disabled={working} className={button} onClick={() => {
        if (window.confirm("폴더 연결을 해제할까요? 원본 폴더와 파일은 삭제되지 않습니다.")) void runAction(async () => { await onRemove(collection.name); setLocation(null); });
      }}>연결 해제</button>
    </div>}
    <div key={location.path} role="region" tabIndex={0} aria-label="파일 목록" className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-1 focus-visible:outline-blue-500">
    {browseError ? <p role="alert" className="text-sm text-red-600">{browseError}</p> : !listing ? <p role="status" className="text-sm text-[#71717A]">파일 목록을 불러오는 중…</p> : <>
      {listing.entries.length === 0 && <p className="py-5 text-center text-sm text-zinc-500 dark:text-zinc-400">비어 있는 폴더입니다.</p>}
      <div className={grid}>{listing.entries.map((entry) => {
        const folder = entry.kind === "directory";
        const error = entryError(entry);
        const counts = entry.counts;
        const emptyFolder = folder && counts?.searchable === 0 && counts.failed === 0 && !error && !collectionStatus;
        const status = collection?.retryingFile === entry.path ? "analyzing" : emptyFolder ? "ignored" : entry.searchStatus;
        return <Tile key={entry.path} name={entry.name} folder={folder} error={error} counts={counts} status={status}
          selected={folder ? undefined : selectedFile?.path === entry.path} onClick={() => {
            if (folder) setLocation({ ...location, path: entry.path });
            else { setSelectedFile(entry); setActionError(null); }
          }} />;
      })}</div>
      {listing.truncated && <p role="status" className="text-xs text-amber-600">항목이 많아 일부만 표시됩니다. 하위 폴더로 이동해 확인해 주세요.</p>}
    </>}
    </div>
    {selectedFile && <section aria-label="파일 정보" className="max-h-[45%] shrink-0 overflow-y-auto overscroll-contain rounded-xl border border-[#E4E4E7] bg-white p-4 text-sm shadow-sm dark:border-[#27272A] dark:bg-[#18181B]">
      <div className="flex items-start justify-between gap-3">
        <h3 className="min-w-0 self-center break-all font-semibold leading-5 text-zinc-900 dark:text-zinc-100">{selectedFile.name}</h3>
        <button type="button" className={`${button} shrink-0`} aria-label="파일 정보 닫기" onClick={() => setSelectedFile(null)}><LuX className="h-4 w-4" /></button>
      </div>
      {searchLabel(selectedFile) && <p className="mt-2 text-xs text-[#71717A]">{searchLabel(selectedFile)}</p>}
      {selectedFile.searchStatus === "ignored" && <p className="mt-1 text-xs text-[#71717A]">{selectedFile.statusReason} 원본 파일은 삭제되지 않습니다.</p>}
      {entryError(selectedFile) && <p role="alert" className="mt-2 whitespace-pre-wrap break-all text-xs text-red-600 dark:text-red-400">{entryError(selectedFile)}</p>}
      <p className="mt-2 break-all text-xs text-[#71717A]">{selectedFile.path}</p>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-zinc-500 dark:text-zinc-400">
        {selectedFile.size !== undefined && <span>크기 {selectedFile.size.toLocaleString()} bytes</span>}
        {selectedFile.modifiedAt && <span>수정 {new Date(selectedFile.modifiedAt).toLocaleString()}</span>}
      </div>
      {location.kind === "local" && <button type="button" className={`${button} mt-3`} disabled={working} onClick={() => void runAction(() => api.openLocalFolderFile({ ...location, path: selectedFile.path }))}>열기</button>}
      {collection && entryError(selectedFile) && <button type="button" className={`${button} mt-3`} disabled={working || collection.syncing} onClick={() => void runAction(() => api.retryFolderFile({ kind: "local", id: collection.name, path: selectedFile.path }))}>{working || collection.retryingFile === selectedFile.path ? "분석 중…" : "재시도"}</button>}
      <button type="button" className={`${button} mt-3`} disabled={working} onClick={() => void runAction(() => api.revealFolderFile({ ...location, path: selectedFile.path }))}>
        {working ? "준비 중…" : location.kind === "maru" ? "다운로드 후 파일 위치 보기" : "파일 위치 보기"}
      </button>
      <p className="mt-1 text-xs text-[#71717A]">{location.kind === "local" ? "열기를 누르면 기본 앱으로 문서를 엽니다. 재시도는 선택한 실패 파일만 다시 분석합니다. 지원되지 않는 형식은 파일 위치 보기를 이용하세요." : "파일 탐색기에서 원본을 열 수 있습니다."}</p>
    </section>}
    {actionError && <p role="alert" className="max-h-16 shrink-0 overflow-y-auto text-sm text-red-600">{actionError}</p>}
  </section>;

  return <div className="min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain pr-1 text-zinc-900 dark:text-zinc-100">
    <section aria-label="내 컴퓨터 폴더">
      <div className="mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2">
        <h3 className={heading}><LuMonitor aria-hidden className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />내 컴퓨터</h3>
        <div className="flex items-center gap-1">
          {disconnecting ? <>
            <span className="text-xs text-[#71717A]">{selectedFolders.filter((name) => collections.some((item) => item.name === name)).length}개 선택</span>
            <button type="button" className={button} disabled={removing} onClick={() => { setDisconnecting(false); setSelectedFolders([]); setRemoveError(null); }}>취소</button>
            <button type="button" className={`${button} text-red-600 dark:text-red-400`} disabled={removing || !selectedFolders.some((name) => collections.some((item) => item.name === name))} onClick={() => void disconnectSelected()}>{removing ? "해제 중…" : "확인"}</button>
          </> : collections.length > 0 && <>
            <button type="button" className={button} onClick={onAdd}><LuFolderPlus aria-hidden className="h-4 w-4" />폴더 연결</button>
            <button type="button" className={`${button} [anchor-name:--folder-actions]`} aria-label="폴더 관리" popoverTarget="folder-actions"><LuEllipsis aria-hidden className="h-4 w-4" /></button>
            <div id="folder-actions" popover="auto" className="inset-auto right-[anchor(right)] top-[anchor(bottom)] m-0 mt-1 rounded-lg border border-zinc-200 bg-white p-1 shadow-md [position-anchor:--folder-actions] dark:border-zinc-700 dark:bg-zinc-900">
              <button type="button" className={button} onClick={() => { setDisconnecting(true); setSelectedFolders([]); setRemoveError(null); }}>연결 해제</button>
            </div>
          </>}
        </div>
      </div>
      {disconnecting && <p className="mb-3 text-xs text-[#71717A]">연결을 해제할 폴더를 선택한 뒤 확인을 누르세요. 원본 폴더와 파일은 삭제되지 않습니다.</p>}
      {removeError && <p role="alert" className="mb-3 text-xs text-red-600">{removeError}</p>}
      {error && <p role="alert" className="mb-3 text-xs text-red-600">{error}</p>}
      <div className={grid}>{collections.map((item) => {
        const name = item.path.split(/[\\/]/).filter(Boolean).at(-1) ?? item.name;
        const failed = item.failedFiles?.length ?? 0;
        const status = analysisStatus(item) ?? (item.sources === 0 && !failed && !item.lastError ? "ignored" : undefined);
        return <div key={item.name} className="flex min-w-0 items-center gap-2">
          {disconnecting && <input type="checkbox" className="h-4 w-4 shrink-0 accent-blue-600" aria-label={`${item.path} 연결 해제 선택`} checked={selectedFolders.includes(item.name)} disabled={removing} onChange={() => toggleFolder(item.name)} />}
          <Tile name={name} selected={disconnecting ? selectedFolders.includes(item.name) : undefined} disabled={removing}
            status={status} counts={{ searchable: item.sources, failed }} error={item.lastError} onClick={() => {
              if (disconnecting) toggleFolder(item.name);
              else setLocation({ kind: "local", id: item.name, name, path: "" });
            }} />
        </div>;
      })}</div>
      {!collections.length && <button type="button" onClick={onAdd} className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 focus-visible:outline-blue-500 dark:border-zinc-700 dark:text-blue-300 dark:hover:bg-blue-950">
        <LuFolderPlus aria-hidden className="h-4 w-4" />내 컴퓨터 폴더 연결
      </button>}
    </section>
    <section aria-label="공유 저장소 MARU" className="border-t border-zinc-200 pt-4 dark:border-zinc-800">
      <div className="mb-2 flex items-center justify-between">
        <h3 className={heading}><LuCloud aria-hidden className="h-4 w-4 text-zinc-500 dark:text-zinc-400" />공유 저장소 <span className="text-xs font-normal text-zinc-500 dark:text-zinc-400">MARU</span></h3>
        <button type="button" className={button} disabled={storageLoading} aria-label="공유 저장소 새로고침" onClick={() => setStorageVersion((value) => value + 1)}><LuRefreshCw className={`h-4 w-4 ${storageLoading ? "motion-safe:animate-spin" : ""}`} /></button>
      </div>
      {storageError ? <p role="alert" className="text-xs text-red-600">{storageError}</p> : storageLoading ? <p role="status" className="text-sm text-[#71717A]">저장소를 불러오는 중…</p> : <>
        <div className={grid}>{storages.map((item) => <Tile key={item.storageId} name={item.name} disabled={disconnecting} onClick={() => setLocation({ kind: "maru", id: item.storageId, name: item.name, path: "" })} />)}</div>
        {!storages.length && <p className="py-2 text-sm text-zinc-500 dark:text-zinc-400">접근 가능한 공유 저장소가 없습니다.</p>}
      </>}
    </section>
  </div>;
}
