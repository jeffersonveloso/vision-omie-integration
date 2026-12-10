import { expect, test } from "@playwright/test";

test("regra com de-para: as linhas da tabela aparecem e são editadas dentro da própria regra", async ({ page }) => {
  await page.goto("/mapeamentos");
  const row = page.getByRole("listitem").filter({ hasText: "det[].produto.codigo_produto" });
  await row.getByRole("button", { name: /Editar|Configurar/ }).click();
  const dialog = page.getByRole("dialog", { name: "Produto" });
  await expect(dialog.getByLabel("Tabela de-para")).toHaveValue("produtos");

  const lines = dialog.getByRole("region", { name: "Linhas da tabela Produtos" });
  await expect(lines.getByText("123", { exact: true })).toBeVisible();

  // Código digitado direto, sem escolher da lista do Omie.
  const code = String(Date.now()).slice(-6);
  await lines.getByLabel("Valor no Vision").fill(code);
  await lines.getByRole("combobox", { name: /no Omie/ }).click();
  await page.getByPlaceholder("Buscar por código ou descrição").fill("7777001");
  await page.getByRole("option", { name: /Usar\s*7777001/ }).click();
  await lines.getByRole("button", { name: "Adicionar" }).click();
  await expect(page.getByText("Linha adicionada")).toBeVisible();
  await expect(lines.getByText(code, { exact: true })).toBeVisible();
  // Adicionar a linha não salva nem fecha a regra.
  await expect(dialog).toBeVisible();

  // Nova tabela criada de dentro da regra já fica selecionada.
  await dialog.getByRole("button", { name: "Nova tabela" }).click();
  const create = page.getByRole("dialog", { name: "Nova tabela de-para" });
  await create.getByLabel("Nome").fill("Produtos alternativos");
  await create.getByLabel("Chave", { exact: true }).fill(`produtos-alt-${code}`);
  await create.getByLabel("Registro do Omie").selectOption("livre");
  await create.getByRole("button", { name: "Criar tabela" }).click();
  await expect(dialog.getByLabel("Tabela de-para")).toHaveValue(`produtos-alt-${code}`);
  await expect(dialog.getByRole("region", { name: "Linhas da tabela Produtos alternativos" }).getByText("Tabela vazia para esta conta")).toBeVisible();
});

test("trazer do Vision pelo código mostra o resultado e o que não existe", async ({ page }) => {
  await page.goto("/pedidos");
  await page.getByRole("button", { name: "Trazer do Vision" }).click();
  const dialog = page.getByRole("dialog", { name: "Trazer pedidos do Vision" });
  await dialog.getByLabel("Códigos dos pedidos no Vision").fill("14100, 999999");
  await dialog.getByLabel("Enviar ao Omie agora").click();
  await dialog.getByRole("button", { name: "Trazer pedidos" }).click();
  await expect(dialog.getByText("1 pedido(s) lido(s) no Vision")).toBeVisible();
  await expect(dialog.getByText("999999")).toBeVisible();
  await expect(dialog.getByRole("link", { name: "Pedido 14100" })).toBeVisible();
});

test("valor fixo e valor se vier vazio: escolher do cadastro do Omie ou digitar o código", async ({ page }) => {
  await page.goto("/mapeamentos");
  // Regra de uma conta: a lista vem da base dela.
  const scope = page.locator("#scope");
  await scope.selectOption({ index: 1 });
  const row = page.getByRole("listitem").filter({ hasText: "informacoes_adicionais.codigo_categoria" });
  await row.getByRole("button", { name: /Editar|Configurar/ }).click();
  const dialog = page.getByRole("dialog", { name: "Categoria" });

  await dialog.getByRole("radio", { name: "Valor fixo" }).click();
  const fixed = dialog.getByRole("radiogroup", { name: "Como informar o valor" }).first();
  await expect(fixed.getByRole("radio", { name: "Escolher do Omie" })).toHaveAttribute("aria-checked", "true");
  await expect(dialog.getByLabel("Cadastro do Omie").first()).toHaveValue("categorias");
  await dialog.locator("#constant").click();
  await page.getByRole("option", { name: /Prestação de serviços/ }).click();
  await expect(dialog.locator("#constant")).toContainText("Prestação de serviços");

  // Digitar: o código vai como está, sem consultar o Omie.
  await fixed.getByRole("radio", { name: "Digitar" }).click();
  await dialog.locator("#constant").fill("1.01.03");
  await expect(dialog.locator("#constant")).toHaveValue("1.01.03");

  // "Valor se vier vazio" também tem as duas formas.
  await dialog.getByRole("radio", { name: "Campo do Vision" }).click();
  const fallback = dialog.getByRole("radiogroup", { name: "Como informar o valor" }).last();
  await fallback.getByRole("radio", { name: "Escolher do Omie" }).click();
  await dialog.locator("#default").click();
  await page.getByRole("option", { name: /Venda de produtos/ }).click();
  await expect(dialog.locator("#default")).toContainText("Venda de produtos");
  await dialog.getByRole("button", { name: "Cancelar" }).click();
});

test("opção com texto enorme no select não quebra o layout da regra", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/mapeamentos");
  const row = page.getByRole("listitem").filter({ hasText: "det[].produto.codigo_produto" });
  await row.getByRole("button", { name: /Editar|Configurar/ }).click();
  const dialog = page.getByRole("dialog", { name: "Produto" });
  const lines = dialog.getByRole("region", { name: "Linhas da tabela Produtos" });

  await lines.getByRole("combobox", { name: /no Omie/ }).click();
  await page.getByPlaceholder("Buscar por código ou descrição").fill("Caixa coletora");
  await page.getByRole("option", { name: /Caixa coletora rígida/ }).click();

  // Escolhido o produto de descrição longa, nada ultrapassa a janela nem ganha rolagem horizontal.
  const overflow = await dialog.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const wide = [...el.querySelectorAll<HTMLElement>("*")].filter((n) => n.getBoundingClientRect().right > box.right + 1 && n.closest("[role=listbox], [cmdk-list]") === null);
    const body = el.querySelector<HTMLElement>(".overflow-y-auto");
    return { wide: wide.map((n) => n.tagName + "." + n.className).slice(0, 5), bodyScrollsX: body ? body.scrollWidth > body.clientWidth + 1 : false };
  });
  expect(overflow).toEqual({ wide: [], bodyScrollsX: false });
  // O botão Adicionar continua visível ao lado do campo.
  await expect(lines.getByRole("button", { name: "Adicionar" })).toBeInViewport();
  await dialog.getByRole("button", { name: "Cancelar" }).click();
});

test("situações do Vision: escolher na lista, procurar no Vision e conferir um código digitado", async ({ page }) => {
  await page.goto("/configuracoes");
  const panel = page.locator("form").first();
  await expect(panel.getByText("Nenhuma situação escolhida")).toBeVisible();

  await panel.getByRole("button", { name: "Procurar situações no Vision" }).click();
  await expect(panel.getByText(/pedido\(s\) em 1 situação/)).toBeVisible();
  await panel.locator("#vision-status-add").click();
  await page.getByRole("option", { name: /CONCLUÍDO \/ FATURADO/ }).click();
  await expect(panel.getByRole("list", { name: "Situações escolhidas" }).getByText("código 2")).toBeVisible();

  // Código digitado que a lista não conhecia: a tela confere no Vision.
  await panel.locator("#vision-status-add").click();
  await page.getByPlaceholder("Buscar pelo nome ou digitar o código").fill("77");
  await page.getByRole("option", { name: /Usar\s*77/ }).click();
  await expect(panel.getByText("código 77")).toBeVisible();
  await expect(panel.getByText("· 0 pedido(s) em 30 dias")).toBeVisible();

  await panel.getByRole("button", { name: "Remover situação 77" }).click();
  await panel.getByRole("button", { name: "Remover situação 2" }).click();
  await expect(panel.getByText("Nenhuma situação escolhida")).toBeVisible();
});

test("situação escolhida em Configurações é salva e aparece ao reabrir a tela", async ({ page }) => {
  await page.goto("/configuracoes");
  const panel = page.locator("form").first();
  await panel.locator("#vision-status-add").click();
  await page.getByRole("option", { name: /CONCLUÍDO \/ FATURADO/ }).click();
  await expect(panel.getByRole("list", { name: "Situações escolhidas" }).getByText("código 2")).toBeVisible();

  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByText("Configurações salvas")).toBeVisible();

  await page.goto("/configuracoes");
  await expect(page.locator("form").first().getByRole("list", { name: "Situações escolhidas" }).getByText("código 2")).toBeVisible();

  // Volta ao estado anterior para não afetar os testes seguintes.
  await page.locator("form").first().getByRole("button", { name: "Remover situação 2" }).click();
  await page.getByRole("button", { name: "Salvar configurações" }).click();
  await expect(page.getByText("Configurações salvas")).toBeVisible();
});

test("campo inválido fora da coleta: o aviso ao salvar mostra o campo e nada é gravado", async ({ page }) => {
  await page.goto("/configuracoes");
  await page.locator("summary", { hasText: "Convenções do retorno ao Vision" }).click();
  const serie = page.locator("#sns");
  await expect(serie).toBeVisible();
  const original = await serie.inputValue();
  // A série aceita até 10 caracteres; 11 é recusado pelo servidor.
  await serie.fill("ABCDEFGHIJK");
  await page.getByRole("button", { name: "Salvar configurações" }).click();

  const aviso = page.locator("#erros-ao-salvar");
  await expect(aviso).toContainText("visionReturn.serieNotaFiscalServico");
  await expect(aviso).toContainText("Nada foi salvo");

  await page.reload();
  await expect(page.getByLabel("Série da NFS-e")).toHaveValue(original);
});
