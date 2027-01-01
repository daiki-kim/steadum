"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";

import type { ContributionLevel } from "@/shared/contributions";
import { afterExit, AreaNav, BackLink, Badge, Button, Card, Checkbox, Chip, ChipCheckbox, ContributionGrid, Dialog, EmptyState, FloatingAction, List, ListRow, Loading, Notice, NumberField, PulseLine, Reveal, SegmentedControl, SelectField, Stepper, TextField, ToastProvider, Unavailable, useToast } from "@/ui";

function ToastButton() {
  const toast = useToast();
  return <Button onClick={() => toast.show("保存しました")}>トーストを出す</Button>;
}

/** DESIGN.md Motion (DESIGN-3): rows the user adds enter, rows they remove fade out, rows from the first render do neither. */
function MotionList() {
  const [rows, setRows] = useState([
    { id: 1, entered: false, leaving: false },
    { id: 2, entered: false, leaving: false },
  ]);
  const nextId = useRef(3);
  const cancels = useRef<Array<() => void>>([]);
  useEffect(() => {
    const pending = cancels.current;
    return () => pending.forEach((cancel) => cancel());
  }, []);
  const remove = (id: number) => {
    setRows((current) => current.map((row) => (row.id === id ? { ...row, leaving: true } : row)));
    cancels.current.push(afterExit(() => setRows((current) => current.filter((row) => row.id !== id))));
  };
  return (
    <>
      <Button variant="secondary" onClick={() => setRows((current) => [...current, { id: nextId.current++, entered: true, leaving: false }])}>
        行を追加
      </Button>
      <List aria-label="動きの一覧">
        {rows.map((row) => (
          <ListRow
            key={row.id}
            data-testid={`motion-row-${row.id}`}
            title={`行 ${row.id}`}
            entered={row.entered}
            leaving={row.leaving}
            actions={
              <Button variant="secondary" onClick={() => remove(row.id)}>
                {`行 ${row.id} を削除`}
              </Button>
            }
          />
        ))}
      </List>
    </>
  );
}

/** A fixed Thursday, never the run date: today's square is the 5th of the last column. */
const MOMENTS_TODAY = "2026-06-18";

/**
 * DESIGN.md Motion > Moments (MOTION-2): the Moments parts at rest on the first render; 「瞬間を再生」 mounts them
 * again asked to play (a moment's trigger), and 「今日を記録」 raises today's square a level. Only that press changes
 * these local maps, so they pass `ownChange` and every change fades (GAP-19); server-read maps fade only on the
 * first read after the user's own save.
 */
function MomentsFixture() {
  const [round, setRound] = useState(0);
  const [todayLevel, setTodayLevel] = useState<ContributionLevel>(0);
  const play = round > 0;
  const levelOf = (date: string): ContributionLevel =>
    date === MOMENTS_TODAY ? todayLevel : ((Number(date.slice(8)) * 7 + Number(date.slice(5, 7))) % 5) as ContributionLevel;
  return (
    <>
      <div className="ui-page__actions">
        <Button variant="secondary" onClick={() => setRound((count) => count + 1)}>
          瞬間を再生
        </Button>
        <Button variant="secondary" onClick={() => setTodayLevel((level) => Math.min(4, level + 1) as ContributionLevel)}>
          今日を記録
        </Button>
      </div>
      <div key={round} data-testid="moments">
        <Reveal play={play} data-testid="moments-reveal">
          <Stepper step={2} play={play} />
          <p>見出し</p>
          <p>本文</p>
          <p>操作</p>
          <p>見本</p>
        </Reveal>
        <ContributionGrid weeks="fit" today={MOMENTS_TODAY} levelOf={levelOf} ownChange play={play} pulse aria-hidden="true" data-testid="moments-grid" />
        {/* A meal map: in a meal area, and with its tone set directly, as a map outside an area would. */}
        <div className="ui-area--meal">
          <ContributionGrid weeks="fit" today={MOMENTS_TODAY} levelOf={levelOf} ownChange pulse aria-hidden="true" data-testid="moments-grid-meal-area" />
        </div>
        <div style={{ "--ui-grid-tone": "var(--color-meal)" } as CSSProperties}>
          <ContributionGrid weeks="fit" today={MOMENTS_TODAY} levelOf={levelOf} ownChange pulse aria-hidden="true" data-testid="moments-grid-meal-tone" />
        </div>
        <div data-testid="moments-pulse">
          <PulseLine play={play} />
        </div>
      </div>
    </>
  );
}

export function UiFixtures() {
  const [plainOpen, setPlainOpen] = useState(false);
  const [guardedOpen, setGuardedOpen] = useState(false);
  const [redirectOpen, setRedirectOpen] = useState(false);
  const redirectTarget = useRef<HTMLParagraphElement>(null);
  const [closeRequests, setCloseRequests] = useState(0);
  const [period, setPeriod] = useState("week");
  const [archived, setArchived] = useState(false);
  const [chipOn, setChipOn] = useState(false);
  const [tagOn, setTagOn] = useState(false);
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
          <p ref={redirectTarget} tabIndex={-1} data-testid="return-target">
            戻り先
          </p>
          <Button variant="secondary" onClick={() => setRedirectOpen(true)}>
            戻り先つきで開く
          </Button>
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
        <Dialog open={redirectOpen} onClose={() => setRedirectOpen(false)} title="戻り先を指定" returnFocusTo={redirectTarget}>
          <TextField label="名前" defaultValue="" />
        </Dialog>
        <Card title="部品" region>
          <Button>主ボタン</Button>
          <Button variant="secondary">副ボタン</Button>
          <Button variant="ghost">ゴースト</Button>
          <Button variant="danger">削除</Button>
          <TextField label="表示名" defaultValue="" />
          <NumberField label="重量" unit="kg" defaultValue="" />
          {/* FIX-13: the shared select, plain, with an error and disabled. */}
          <SelectField label="単位" defaultValue="g">
            <option value="g">グラム</option>
            <option value="ml">ミリリットル</option>
          </SelectField>
          <SelectField label="区分" defaultValue="" error="区分を選んでください">
            <option value="">選択してください</option>
            <option value="breakfast">朝食</option>
          </SelectField>
          <SelectField label="変更できない単位" defaultValue="g" disabled>
            <option value="g">グラム</option>
          </SelectField>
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
          <Chip pressed={chipOn} offMark="+" onClick={() => setChipOn(!chipOn)}>
            チップ
          </Chip>
          <ChipCheckbox label="タグのチップ" checked={tagOn} onChange={(event) => setTagOn(event.target.checked)} />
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
        <Card title="動き" region>
          <MotionList />
        </Card>
        <Card title="瞬間" region>
          <MomentsFixture />
        </Card>
        <AreaNav
          label="エリアのナビ"
          sections={[
            { href: "/ui-fixtures", label: "エリアの記録" },
            { href: "/ui-fixtures/other", label: "エリアの項目" },
          ]}
        />
        <EmptyState title="記録はまだありません" action={{ label: "記録する", onClick: () => {} }} />
        <Loading />
        <Unavailable onRetry={() => {}} />
      </main>
    </ToastProvider>
  );
}
