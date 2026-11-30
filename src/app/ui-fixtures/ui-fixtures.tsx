"use client";

import { useState } from "react";

import { AreaNav, BackLink, Badge, Button, Card, Checkbox, Dialog, EmptyState, FloatingAction, List, ListRow, Loading, Notice, NumberField, SegmentedControl, TextField, ToastProvider, Unavailable, useToast } from "@/ui";

function ToastButton() {
  const toast = useToast();
  return <Button onClick={() => toast.show("保存しました")}>トーストを出す</Button>;
}

export function UiFixtures() {
  const [plainOpen, setPlainOpen] = useState(false);
  const [guardedOpen, setGuardedOpen] = useState(false);
  const [closeRequests, setCloseRequests] = useState(0);
  const [period, setPeriod] = useState("week");
  const [archived, setArchived] = useState(false);
  return (
    <ToastProvider>
      <main id="main" className="ui-main">
        <h1 className="ui-page-title">UI fixtures</h1>
        <Card title="ダイアログ" region>
          <Button onClick={() => setPlainOpen(true)}>ダイアログを開く</Button>
          <p data-testid="plain-state">{plainOpen ? "開いている" : "閉じている"}</p>
          <Button variant="secondary" onClick={() => setGuardedOpen(true)}>
            閉じない確認を開く
          </Button>
          <p data-testid="guarded-state">{guardedOpen ? "開いている" : "閉じている"}</p>
          <p data-testid="close-requests">{closeRequests}</p>
        </Card>
        <Dialog open={plainOpen} onClose={() => setPlainOpen(false)} title="食品を追加" description="量を入力してください">
          <NumberField label="量" unit="g" defaultValue="" />
        </Dialog>
        <Dialog open={guardedOpen} onClose={() => setCloseRequests((count) => count + 1)} title="未保存の変更があります">
          <TextField label="メモ" defaultValue="" />
          <Button variant="danger" onClick={() => setGuardedOpen(false)}>
            破棄して閉じる
          </Button>
        </Dialog>
        <Card title="部品" region>
          <Button>主ボタン</Button>
          <Button variant="secondary">副ボタン</Button>
          <Button variant="ghost">ゴースト</Button>
          <Button variant="danger">削除</Button>
          <TextField label="表示名" defaultValue="" />
          <NumberField label="重量" unit="kg" defaultValue="" />
          <SegmentedControl
            label="期間"
            value={period}
            onChange={setPeriod}
            options={[
              { value: "week", label: "週" },
              { value: "month", label: "月" },
            ]}
          />
          <ToastButton />
        </Card>
        <Card title="画面の部品" region>
          <BackLink href="/ui-fixtures">一覧へ戻る</BackLink>
          <Checkbox label="アーカイブ済みも表示" checked={archived} onChange={(event) => setArchived(event.target.checked)} />
          <span className="ui-badges">
            <Badge>共通</Badge>
            <Badge tone="archived">アーカイブ済み</Badge>
          </span>
          <Notice>共通の項目は編集できません</Notice>
          <FloatingAction href="/ui-fixtures">作成する</FloatingAction>
          <List aria-label="行の一覧">
            <ListRow title="行のリンク" meta="補足" href="/ui-fixtures" />
            <ListRow title="行のボタン" meta="補足" onSelect={() => {}} actions={<Button variant="secondary">行の操作</Button>} />
          </List>
        </Card>
        <AreaNav
          label="エリアのナビ"
          sections={[
            { href: "/ui-fixtures", label: "エリアの記録" },
            { href: "/ui-fixtures/other", label: "エリアの項目" },
          ]}
        />
        <EmptyState title="記録はまだありません" action={<Button>記録する</Button>} />
        <Loading />
        <Unavailable onRetry={() => {}} />
      </main>
    </ToastProvider>
  );
}
