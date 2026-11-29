"use client";

import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";

import { apiFetch } from "@/client/api";
import { useRefusedChanges, useSaveAction, useSaveField } from "@/client/use-save-field";
import { Button, Card, EmptyState, Loading, TextField, Unavailable } from "@/ui";
import { ConfirmDialog, ConflictNotice, PageError, SaveStatus } from "@/ui/save";

type Menu = { id: string; name: string; note: string; version: number };

const MENUS = ["save-fixture", "menus"];
const API = "/ui-fixtures/api/menus";

const validateName = (name: string) => (name.trim() === "" ? "メニュー名を入力してください" : null);
const nameOf = (current: unknown) => (current as Menu).name;

function CreateMenu() {
  const field = useSaveField<string>({
    slot: "save-fixture:create",
    label: "新しいメニュー",
    value: "",
    clearOnSaved: true,
    validate: validateName,
    toRequest: (name) => ({ method: "POST", path: API, body: { name } }),
    invalidates: [MENUS],
  });
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    field.submit();
  };
  return (
    <Card title="メニューを追加" region>
      <form onSubmit={onSubmit} data-testid="create-menu">
        <TextField label="新しいメニュー名" value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} />
        <SaveStatus state={field.state} label="新しいメニュー" reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
        <Button type="submit">追加</Button>
      </form>
    </Card>
  );
}

function MenuRow({ menu }: { menu: Menu }) {
  const field = useSaveField<string>({
    slot: `save-fixture:menu:${menu.id}:name`,
    label: "メニュー名",
    value: menu.name,
    autosaveMs: 500,
    validate: validateName,
    toRequest: (name) => ({ method: "PATCH", path: `${API}/${menu.id}`, body: { name, version: menu.version } }),
    fromCurrent: nameOf,
    invalidates: [MENUS],
  });
  const note = useSaveField<string>({
    slot: `save-fixture:menu:${menu.id}:note`,
    label: "メモ",
    value: menu.note,
    toRequest: (text) => ({ method: "PATCH", path: `${API}/${menu.id}`, body: { note: text, version: menu.version } }),
    fromCurrent: (current) => (current as Menu).note,
    invalidates: [MENUS],
  });
  const remove = useSaveAction({
    slot: `save-fixture:delete:${menu.id}`,
    label: "メニューの削除",
    request: { method: "DELETE", path: `${API}/${menu.id}` },
    confirm: true,
    invalidates: [MENUS],
  });
  return (
    <li data-testid={`menu-${menu.id}`} className="ui-card" style={{ display: "grid", gap: 8 }}>
      <TextField label="メニュー名" value={field.draft} error={field.error ?? undefined} onChange={(event) => field.setDraft(event.target.value)} onBlur={field.submit} />
      <SaveStatus state={field.state} label="メニュー名" reason={field.reason} onRetry={field.retry} onDiscard={field.discard} />
      {field.conflict ? (
        <ConflictNotice label="メニュー名" latest={field.conflict.latest} mine={field.conflict.mine} onUseLatest={field.conflict.useLatest} onKeepMine={field.conflict.keepMine} />
      ) : null}
      <TextField label="メモ" value={note.draft} error={note.error ?? undefined} onChange={(event) => note.setDraft(event.target.value)} onBlur={note.submit} />
      <SaveStatus state={note.state} label="メモ" reason={note.reason} onRetry={note.retry} onDiscard={note.discard} />
      <div>
        <Button variant="danger" onClick={remove.run}>
          削除
        </Button>
        <SaveStatus state={remove.state} label="メニューの削除" reason={remove.reason} onRetry={remove.retry} onDiscard={remove.discard} />
      </div>
      <ConfirmDialog
        open={remove.confirming}
        title="メニューを削除しますか"
        description={`「${menu.name}」を削除します。元に戻せません。`}
        confirmLabel="削除する"
        onConfirm={remove.confirm}
        onCancel={remove.cancel}
      />
    </li>
  );
}

function RefusedChanges() {
  const refused = useRefusedChanges("save-fixture:");
  return (
    <>
      {refused.map((change) => (
        <PageError key={change.slot} kind={change.kind} onDismiss={change.discard} />
      ))}
    </>
  );
}

export function SaveFixture() {
  const menus = useQuery({
    queryKey: MENUS,
    queryFn: async () => (await apiFetch<{ menus: Menu[] }>({ method: "GET", path: API })).data.menus,
  });
  return (
    <>
      <h1 className="ui-page-title">保存状態フィクスチャ</h1>
      <RefusedChanges />
      <CreateMenu />
      <Card title="メニュー" region>
        {menus.isPending ? (
          <Loading />
        ) : menus.isError ? (
          <Unavailable onRetry={() => void menus.refetch()} />
        ) : menus.data.length === 0 ? (
          <EmptyState title="メニューはまだありません" description="上のフォームから追加してください。" headingLevel={3} />
        ) : (
          <ul style={{ display: "grid", gap: 16, margin: 0, padding: 0, listStyle: "none" }}>
            {menus.data.map((menu) => (
              <MenuRow key={menu.id} menu={menu} />
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
