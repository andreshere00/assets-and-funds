import {
  Banknote,
  Briefcase,
  CalendarRange,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import {
  InteractivePie,
  type PieItem,
} from "@/components/finance/interactive-pie";
import { positionKey } from "@/app/cartera/weights";
import { ratio, sumDecimals } from "@/lib/decimal";
import { Amount } from "@/components/finance/amount";
import { Delta } from "@/components/finance/delta";
import { ConnectionTokenDialog } from "@/components/finance/connection-token-dialog";
import { ProviderMark } from "@/components/finance/provider-mark";
import { PerformanceChart } from "@/components/finance/performance-chart";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiErrorState } from "@/components/finance/api-error-state";
import { getApiClient } from "@/lib/api/client";
import { attempt } from "@/lib/api/errors";
import type { Connection } from "@/lib/api/generated";
import { formatDateTime, formatPercent, type Locale } from "@/lib/format";
import { allocationWithCashAsFixedIncome, valueByKind } from "@/lib/mix";
import { getPrivacy } from "@/lib/preferences";
import { providerNameEntries } from "@/lib/providers";

const STATUS_TONE: Record<Connection["status"], string> = {
  ok: "bg-positive-soft text-positive",
  "needs-reauth": "bg-warning-soft text-warning",
  degraded: "bg-warning-soft text-warning",
  error: "bg-negative-soft text-negative",
};
const SEVERITY: Connection["status"][] = [
  "ok",
  "degraded",
  "needs-reauth",
  "error",
];

/** Resumen: key figures, asset classes and providers with their connection state. */
export default async function OverviewPage(): Promise<React.JSX.Element> {
  const [t, tc, tp, ta, tv, locale, hidden, api] = [
    await getTranslations("overview"),
    await getTranslations("overview.performance"),
    await getTranslations("portfolio"),
    await getTranslations("assetClass"),
    await getTranslations("privacy"),
    (await getLocale()) as Locale,
    await getPrivacy(),
    await getApiClient(),
  ];
  const result = await attempt(
    Promise.all([api.getSummary(), api.getConnections()]),
  );
  // the chart is optional: without a series the rest of the summary still shows
  const history = await attempt(api.getNetWorthHistory());
  const series = history.ok
    ? history.data.points.map((p) => ({
        date: p.date,
        value: p.value.amount,
      }))
    : [];
  if (!result.ok) {
    return (
      <main
        id="main"
        className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6"
      >
        <h1 className="font-serif text-4xl">{t("title")}</h1>
        <ApiErrorState error={result.error} />
      </main>
    );
  }
  const [summary, connections] = result.data;
  // the mix is optional: if positions fail, the rest of the summary still shows
  const positions = await attempt(api.getPositions());
  const held = positions.ok ? positions.data.items : [];
  const cashEur = summary.cash_total.amount;
  const pieLabels = {
    hint: tp("mixHint"),
    items: tp("mixItems"),
    amount: tp("mixAmount"),
    share: tp("mixShare"),
    clear: tp("mixClear"),
  };
  /** Largest positions of a slice, with their share of `total`, as the pie lists them. */
  const topItems = (
    rows: readonly (typeof held)[number][],
    total: string,
  ): { items: PieItem[]; more?: string } => {
    const sorted = [...rows].sort(
      (x, y) => Number(y.value_eur.amount) - Number(x.value_eur.amount), // ordering only
    );
    return {
      items: sorted.slice(0, 5).map((p) => ({
        key: positionKey(p),
        label: p.instrument.name,
        weight: ratio(p.value_eur.amount, total),
        value: (
          <Amount
            value={p.value_eur}
            locale={locale}
            hidden={hidden}
            hiddenLabel={tv("amountHidden")}
          />
        ),
      })),
      more:
        sorted.length > 5
          ? tp("mixMore", { count: sorted.length - 5 })
          : undefined,
    };
  };
  const cashItem = (total: string): PieItem => ({
    key: "cash",
    label: ta("cash"),
    weight: ratio(cashEur, total),
    value: (
      <Amount
        value={summary.cash_total}
        locale={locale}
        hidden={hidden}
        hiddenLabel={tv("amountHidden")}
      />
    ),
  });
  const classes = allocationWithCashAsFixedIncome(summary.allocation);
  const classesTotal = sumDecimals(classes.map((c) => c.value.amount));
  const kinds = valueByKind(held, cashEur);
  const kindsTotal = sumDecimals(kinds.map((k) => k.value));
  const names = new Map(providerNameEntries(connections.items));
  const name = (id: string): string => names.get(id) ?? id;
  const warned = new Map(summary.warnings.map((w) => [w.provider_id, w]));
  // worst status among a provider's connections
  const statusOf = (id: string): Connection["status"] =>
    connections.items
      .filter((c) => c.provider_id === id)
      .map((c) => c.status)
      .reduce(
        (a, b) => (SEVERITY.indexOf(b) > SEVERITY.indexOf(a) ? b : a),
        "ok" as Connection["status"],
      );

  const tokenLabels = (provider: string) => ({
    open: t("token.open", { provider }),
    title: t("token.title", { provider }),
    help: t("token.help"),
    field: t("token.field"),
    submit: t("token.submit"),
    close: t("token.close"),
    sending: t("token.sending"),
    result: {
      ok: t("token.result.ok"),
      failed: t("token.result.failed"),
      locked: t("token.result.retry"),
      skipped: t("token.result.retry"),
      error: t("token.result.error"),
    },
  });

  return (
    <main
      id="main"
      className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-6"
    >
      <div>
        <h1 className="font-serif text-4xl">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">
          {t("asOf", { date: formatDateTime(summary.as_of, locale) })}
        </p>
      </div>

      {summary.warnings.length > 0 && (
        <Alert>
          <TriangleAlert aria-hidden />
          <AlertDescription>
            {t("warningsIncluded", {
              providers: summary.warnings
                .map((w) => name(w.provider_id))
                .join(", "),
            })}
          </AlertDescription>
        </Alert>
      )}

      <section
        aria-label={t("title")}
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <Card className="justify-center">
          <CardHeader>
            <p className="text-muted-foreground flex items-center gap-2 text-xs tracking-widest uppercase">
              <Briefcase aria-hidden className="size-3.5" />
              {t("total")}
            </p>
            <CardTitle className="font-sans text-3xl font-bold">
              <Amount
                value={summary.total_value}
                locale={locale}
                hidden={hidden}
                hiddenLabel={tv("amountHidden")}
              />
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className="justify-center">
          <CardHeader>
            <p className="text-muted-foreground flex items-center gap-2 text-xs tracking-widest uppercase">
              <TrendingUp aria-hidden className="size-3.5" />
              {t("gain")}
            </p>
            <CardTitle className="text-xl">
              <Delta
                gain={summary.unrealized_gain}
                locale={locale}
                hidden={hidden}
                hiddenLabel={tv("amountHidden")}
              />
            </CardTitle>
          </CardHeader>
        </Card>
        <Card className="justify-center">
          <CardHeader>
            <p className="text-muted-foreground flex items-center gap-2 text-xs tracking-widest uppercase">
              <CalendarRange aria-hidden className="size-3.5" />
              {t("change")}
            </p>
            <CardTitle className="text-xl">
              <Delta
                gain={summary.change_ytd}
                locale={locale}
                hidden={hidden}
                hiddenLabel={tv("amountHidden")}
              />
            </CardTitle>
            <p className="text-muted-foreground text-xs">{t("changeNote")}</p>
          </CardHeader>
        </Card>
        <Card className="justify-center">
          <CardHeader>
            <p className="text-muted-foreground flex items-center gap-2 text-xs tracking-widest uppercase">
              <Banknote aria-hidden className="size-3.5" />
              {t("cash")}
            </p>
            <CardTitle className="font-sans! text-xl font-bold">
              <Amount
                value={summary.cash_total}
                locale={locale}
                hidden={hidden}
                hiddenLabel={tv("amountHidden")}
              />
            </CardTitle>
            <p className="text-muted-foreground text-xs">
              {t("cashWeight", {
                weight: formatPercent(summary.cash_weight, locale),
              })}
            </p>
          </CardHeader>
        </Card>
      </section>

      <PerformanceChart
        points={series}
        locale={locale}
        hidden={hidden}
        labels={{
          title: tc("title"),
          rangeGroup: tc("rangeGroup"),
          ranges: {
            "1w": tc("range.1w"),
            "1m": tc("range.1m"),
            "3m": tc("range.3m"),
            "6m": tc("range.6m"),
            "1y": tc("range.1y"),
            all: tc("range.all"),
          },
          series: tc("series"),
          pause: tc("pause"),
          play: tc("play"),
          replay: tc("replay"),
          summary: tc.raw("summary") as string,
          summaryHidden: tc.raw("summaryHidden") as string,
          hiddenAmount: tv("amountHidden"),
        }}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="font-serif text-2xl">
              {t("allocation")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <InteractivePie
              locale={locale}
              label={t("allocation")}
              labels={{ ...pieLabels, filter: t("filterClass") }}
              slices={classes.map((c) => {
                const rows = held.filter(
                  (p) => p.instrument.asset_class === c.key,
                );
                const cash = c.key === "fixed-income";
                const top = topItems(rows, classesTotal);
                return {
                  key: c.key,
                  label: ta(c.key),
                  weight: c.weight,
                  meta: tp("mixCount", { count: rows.length }),
                  href: rows.length > 0 ? `/cartera?clase=${c.key}` : undefined,
                  value: (
                    <Amount
                      value={c.value}
                      locale={locale}
                      hidden={hidden}
                      hiddenLabel={tv("amountHidden")}
                    />
                  ),
                  items:
                    cash && Number(cashEur) > 0
                      ? [...top.items, cashItem(classesTotal)]
                      : top.items,
                  more: top.more,
                };
              })}
            />
          </CardContent>
        </Card>

        {kinds.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="font-serif text-2xl">
                {tp("mixTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <InteractivePie
                locale={locale}
                label={tp("mixTitle")}
                labels={{ ...pieLabels, filter: tp("mixFilter") }}
                slices={kinds.map((k) => {
                  const rows = held.filter((p) => p.instrument.kind === k.key);
                  const isCash = k.key === "cash";
                  const top = topItems(rows, kindsTotal);
                  return {
                    key: k.key,
                    label: isCash ? ta("cash") : tp(`kind.${k.key}`),
                    weight: k.weight,
                    meta: isCash ? "" : tp("mixCount", { count: rows.length }),
                    // the key comes from instrument.kind, a valid `tipo`
                    href: isCash ? undefined : `/cartera?tipo=${k.key}`,
                    value: (
                      <Amount
                        value={{ amount: k.value, currency: "EUR" }}
                        locale={locale}
                        hidden={hidden}
                        hiddenLabel={tv("amountHidden")}
                      />
                    ),
                    items: isCash ? [cashItem(kindsTotal)] : top.items,
                    more: top.more,
                  };
                })}
              />
            </CardContent>
          </Card>
        )}

        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="font-serif text-2xl">
              {t("providers")}
            </CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              {summary.by_provider.map((p) => {
                const status = statusOf(p.provider_id);
                const warning = warned.get(p.provider_id);
                return (
                  <li
                    key={p.provider_id}
                    className="bg-muted/40 flex flex-col gap-3 p-4 text-sm"
                  >
                    <div className="flex min-h-8 items-center justify-between gap-2 text-base font-medium">
                      <ProviderMark
                        providerId={p.provider_id}
                        name={name(p.provider_id)}
                      />
                      <Badge variant="outline" className={STATUS_TONE[status]}>
                        {tp(`status.${status}`)}
                      </Badge>
                    </div>
                    <p className="flex items-baseline justify-between gap-2 tabular-nums">
                      <span className="text-xl font-semibold">
                        <Amount
                          value={p.value}
                          locale={locale}
                          hidden={hidden}
                          hiddenLabel={tv("amountHidden")}
                        />
                      </span>
                      <span className="text-muted-foreground">
                        {formatPercent(p.weight, locale)}
                      </span>
                    </p>
                    <span aria-hidden className="bg-muted block h-1.5">
                      <span
                        className="bg-primary block h-full"
                        style={{
                          width: `${Math.round(Number(p.weight) * 100)}%`,
                        }}
                      />
                    </span>
                    {connections.items
                      .filter(
                        (c) =>
                          c.provider_id === p.provider_id &&
                          c.channel === "private-api",
                      )
                      .map((c) => (
                        <div key={c.id}>
                          <ConnectionTokenDialog
                            connectionId={c.id}
                            highlight={c.status === "needs-reauth"}
                            labels={tokenLabels(name(p.provider_id))}
                          />
                        </div>
                      ))}
                    {warning && (
                      <span className="text-muted-foreground">
                        {t(`warning.${warning.code}`, {
                          date: warning.as_of
                            ? formatDateTime(warning.as_of, locale)
                            : "",
                        })}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </CardContent>
        </Card>
      </div>
    </main>
  );
}
