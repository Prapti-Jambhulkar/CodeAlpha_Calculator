(() => {
  "use strict";

  const STORAGE_KEY = "pro_calc_state_v1";
  const MAX_HISTORY = 30;
  const MAX_INPUT_LENGTH = 16;

  const OP_SYMBOLS = {
    "+": "+",
    "-": "−",
    "*": "×",
    "/": "÷",
    "^": "^",
  };

  const PRECEDENCE = {
    "+": 1,
    "-": 1,
    "*": 2,
    "/": 2,
    "u-": 3,
    "u+": 3,
    "^": 4,
  };

  const RIGHT_ASSOC = new Set(["^", "u-", "u+"]);
  const FUNCTIONS = new Set(["sin", "cos", "tan", "log", "ln", "sqrt"]);

  // DOM Elements
  const appShell = document.querySelector(".app-shell");
  const modeButtons = document.querySelectorAll(".mode-btn");
  const scientificPanel = document.getElementById("scientific-panel");
  const themeToggle = document.getElementById("theme-toggle");
  const historyToggle = document.getElementById("history-toggle");
  const historyPanel = document.getElementById("history-panel");
  const historyList = document.getElementById("history-list");
  const historyEmpty = document.getElementById("history-empty");
  const clearHistoryBtn = document.getElementById("clear-history");

  const memoryBadge = document.getElementById("memory-badge");
  const angleBadge = document.getElementById("angle-badge");
  const angleToggleBtn = document.getElementById("angle-toggle");
  const expressionDisplay = document.getElementById("expression-display");
  const resultDisplay = document.getElementById("result-display");
  const previewDisplay = document.getElementById("preview-display");
  const memoryButtons = document.querySelectorAll(".mem-btn");
  const keypadContainer = document.querySelector(".calculator");

  // Application State
  const state = {
    tokens: [],
    currentInput: "0",
    hasTypedNumber: false,
    justEvaluated: false,
    lastResult: 0,
    lastRepeatOp: null,
    error: null,
    memory: 0,
    hasMemory: false,
    mode: "standard",
    angleUnit: "DEG",
    theme: "dark",
    history: [],
    historyOpen: false,
  };

  // ---------- Persistence ----------
  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.theme === "light" || saved.theme === "dark") {
        state.theme = saved.theme;
      }
      if (saved.mode === "standard" || saved.mode === "scientific") {
        state.mode = saved.mode;
      }
      if (saved.angleUnit === "DEG" || saved.angleUnit === "RAD") {
        state.angleUnit = saved.angleUnit;
      }
      if (typeof saved.memory === "number" && Number.isFinite(saved.memory)) {
        state.memory = saved.memory;
        state.hasMemory = Boolean(saved.hasMemory);
      }
      if (Array.isArray(saved.history)) {
        state.history = saved.history.slice(0, MAX_HISTORY);
      }
    } catch {
      // Ignore storage read errors
    }
  }

  function saveState() {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          theme: state.theme,
          mode: state.mode,
          angleUnit: state.angleUnit,
          memory: state.memory,
          hasMemory: state.hasMemory,
          history: state.history,
        })
      );
    } catch {
      // Ignore storage write errors
    }
  }

  // ---------- Formatting & Math Helpers ----------
  function cleanFloat(num) {
    if (!Number.isFinite(num)) return num;
    if (Math.abs(num) < 1e-12) return 0;
    return Number(num.toPrecision(12));
  }

  function formatNumber(num) {
    if (!Number.isFinite(num)) {
      return "Error";
    }
    const cleaned = cleanFloat(num);
    if (cleaned === 0) return "0";

    const abs = Math.abs(cleaned);
    if (abs >= 1e12 || (abs > 0 && abs < 1e-7)) {
      return cleaned.toExponential(6).replace(/\.?0+e/, "e");
    }

    const str = String(cleaned);
    const [intPart, decPart] = str.split(".");
    const formattedInt = Number(intPart).toLocaleString("en-US");
    return decPart !== undefined ? `${formattedInt}.${decPart}` : formattedInt;
  }

  function formatInputString(raw) {
    if (raw === "" || raw === "-") return raw || "0";
    if (raw.includes("e") || raw.includes("E")) {
      const n = Number(raw);
      return Number.isFinite(n) ? formatNumber(n) : raw;
    }
    const isNeg = raw.startsWith("-");
    const unsigned = isNeg ? raw.slice(1) : raw;
    const [intPart, decPart] = unsigned.split(".");
    const formattedInt = intPart ? Number(intPart).toLocaleString("en-US") : "0";
    const sign = isNeg ? "-" : "";
    return decPart !== undefined ? `${sign}${formattedInt}.${decPart}` : `${sign}${formattedInt}`;
  }

  function toRadians(val) {
    return state.angleUnit === "DEG" ? (val * Math.PI) / 180 : val;
  }

  function computeTrig(fn, val) {
    if (state.angleUnit === "DEG") {
      const mod = ((val % 360) + 360) % 360;
      if (fn === "tan" && (mod === 90 || mod === 270)) {
        throw new Error("Undefined");
      }
      if (fn === "sin" && (mod === 0 || mod === 180)) return 0;
      if (fn === "cos" && (mod === 90 || mod === 270)) return 0;
    }
    const rad = toRadians(val);
    const result = Math[fn](rad);
    if (!Number.isFinite(result) || Math.abs(result) > 1e15) {
      throw new Error("Undefined");
    }
    return cleanFloat(result);
  }

  function computeFactorial(n) {
    if (!Number.isInteger(n) || n < 0) {
      throw new Error("Invalid input");
    }
    if (n > 170) {
      throw new Error("Overflow");
    }
    let acc = 1;
    for (let i = 2; i <= n; i += 1) {
      acc *= i;
    }
    return acc;
  }

  // ---------- Safe Shunting-Yard Evaluator ----------
  function isValueToken(tok) {
    return (
      tok.type === "number" ||
      tok.type === "const" ||
      (tok.type === "paren" && tok.value === ")")
    );
  }

  function tokenizeForEval(rawTokens) {
    const out = [];
    let openParens = 0;

    for (const tok of rawTokens) {
      if (tok.type === "paren" && tok.value === "(") {
        if (out.length > 0 && isValueToken(out[out.length - 1])) {
          out.push({ type: "op", value: "*" });
        }
        openParens += 1;
        out.push(tok);
      } else if (tok.type === "paren" && tok.value === ")") {
        if (openParens > 0) {
          openParens -= 1;
          out.push(tok);
        }
      } else if (tok.type === "fn") {
        if (out.length > 0 && isValueToken(out[out.length - 1])) {
          out.push({ type: "op", value: "*" });
        }
        out.push(tok);
      } else if (tok.type === "const" || tok.type === "number") {
        if (out.length > 0 && isValueToken(out[out.length - 1])) {
          out.push({ type: "op", value: "*" });
        }
        out.push(tok);
      } else {
        out.push(tok);
      }
    }

    while (openParens > 0) {
      out.push({ type: "paren", value: ")" });
      openParens -= 1;
    }

    return out;
  }

  function evaluateTokens(rawTokens) {
    const tokens = tokenizeForEval(rawTokens);
    if (tokens.length === 0) return 0;

    const outputQueue = [];
    const opStack = [];

    for (let i = 0; i < tokens.length; i += 1) {
      const tok = tokens[i];
      const prev = i > 0 ? tokens[i - 1] : null;

      if (tok.type === "number") {
        const val = Number(tok.value);
        if (!Number.isFinite(val)) throw new Error("Invalid input");
        outputQueue.push({ type: "val", value: val });
      } else if (tok.type === "const") {
        const val = tok.value === "pi" ? Math.PI : Math.E;
        outputQueue.push({ type: "val", value: val });
      } else if (tok.type === "fn") {
        opStack.push(tok);
      } else if (tok.type === "paren" && tok.value === "(") {
        opStack.push(tok);
      } else if (tok.type === "paren" && tok.value === ")") {
        while (
          opStack.length > 0 &&
          !(opStack[opStack.length - 1].type === "paren" && opStack[opStack.length - 1].value === "(")
        ) {
          outputQueue.push(opStack.pop());
        }
        if (opStack.length === 0) {
          throw new Error("Syntax error");
        }
        opStack.pop(); // Pop '('
        if (opStack.length > 0 && opStack[opStack.length - 1].type === "fn") {
          outputQueue.push(opStack.pop());
        }
      } else if (tok.type === "op") {
        let op = tok.value;
        const isUnary =
          (op === "-" || op === "+") &&
          (!prev || prev.type === "op" || (prev.type === "paren" && prev.value === "("));
        if (isUnary) {
          op = op === "-" ? "u-" : "u+";
        }

        if (!isUnary) {
          while (opStack.length > 0) {
            const top = opStack[opStack.length - 1];
            if (top.type === "fn") {
              outputQueue.push(opStack.pop());
              continue;
            }
            if (top.type === "op") {
              const pTop = PRECEDENCE[top.value];
              const pCur = PRECEDENCE[op];
              if ((!RIGHT_ASSOC.has(op) && pCur <= pTop) || (RIGHT_ASSOC.has(op) && pCur < pTop)) {
                outputQueue.push(opStack.pop());
                continue;
              }
            }
            break;
          }
        }
        opStack.push({ type: "op", value: op });
      }
    }

    while (opStack.length > 0) {
      const top = opStack.pop();
      if (top.type === "paren") {
        throw new Error("Syntax error");
      }
      outputQueue.push(top);
    }

    const evalStack = [];
    for (const item of outputQueue) {
      if (item.type === "val") {
        evalStack.push(item.value);
      } else if (item.type === "fn") {
        if (evalStack.length < 1) throw new Error("Syntax error");
        const arg = evalStack.pop();
        let res;
        switch (item.value) {
          case "sin":
          case "cos":
          case "tan":
            res = computeTrig(item.value, arg);
            break;
          case "log":
            if (arg <= 0) throw new Error("Domain error");
            res = Math.log10(arg);
            break;
          case "ln":
            if (arg <= 0) throw new Error("Domain error");
            res = Math.log(arg);
            break;
          case "sqrt":
            if (arg < 0) throw new Error("Invalid input");
            res = Math.sqrt(arg);
            break;
          default:
            throw new Error("Unknown function");
        }
        evalStack.push(cleanFloat(res));
      } else if (item.type === "op") {
        if (item.value === "u-" || item.value === "u+") {
          if (evalStack.length < 1) throw new Error("Syntax error");
          const a = evalStack.pop();
          evalStack.push(item.value === "u-" ? -a : a);
        } else {
          if (evalStack.length < 2) throw new Error("Syntax error");
          const b = evalStack.pop();
          const a = evalStack.pop();
          let res;
          switch (item.value) {
            case "+":
              res = a + b;
              break;
            case "-":
              res = a - b;
              break;
            case "*":
              res = a * b;
              break;
            case "/":
              if (b === 0) throw new Error("Cannot divide by zero");
              res = a / b;
              break;
            case "^":
              res = Math.pow(a, b);
              if (Number.isNaN(res)) throw new Error("Invalid input");
              break;
            default:
              throw new Error("Unknown operator");
          }
          if (!Number.isFinite(res)) {
            throw new Error("Overflow");
          }
          evalStack.push(cleanFloat(res));
        }
      }
    }

    if (evalStack.length !== 1) {
      throw new Error("Syntax error");
    }
    return evalStack[0];
  }

  // ---------- Token & Expression Builders ----------
  function buildFullTokens() {
    const tokens = [...state.tokens];
    if (state.hasTypedNumber) {
      const normalized = state.currentInput.endsWith(".")
        ? state.currentInput.slice(0, -1)
        : state.currentInput;
      tokens.push({ type: "number", value: normalized || "0" });
    }
    return tokens;
  }

  function tokensToString(tokens) {
    return tokens
      .map((tok, idx) => {
        if (tok.type === "number") return formatInputString(tok.value);
        if (tok.type === "const") return tok.value === "pi" ? "π" : "e";
        if (tok.type === "fn") return `${tok.value === "sqrt" ? "√" : tok.value}`;
        if (tok.type === "paren") return tok.value;
        if (tok.type === "op") {
          const prev = idx > 0 ? tokens[idx - 1] : null;
          const isUnary =
            tok.value === "-" &&
            (!prev || prev.type === "op" || (prev.type === "paren" && prev.value === "("));
          return isUnary ? "−" : ` ${OP_SYMBOLS[tok.value] || tok.value} `;
        }
        return "";
      })
      .join("")
      .replace(/\s+/g, " ")
      .trim();
  }

  function getActiveNumericValue() {
    if (state.error) return null;
    if (state.hasTypedNumber) {
      const n = Number(state.currentInput);
      return Number.isFinite(n) ? n : null;
    }
    if (state.justEvaluated) {
      return state.lastResult;
    }
    const tokens = buildFullTokens();
    if (tokens.length > 0) {
      try {
        return evaluateTokens(tokens);
      } catch {
        return state.lastResult;
      }
    }
    return Number(state.currentInput) || 0;
  }

  function commitCurrentNumber() {
    if (!state.hasTypedNumber) return;
    const normalized = state.currentInput.endsWith(".")
      ? state.currentInput.slice(0, -1)
      : state.currentInput;
    state.tokens.push({ type: "number", value: normalized || "0" });
    state.hasTypedNumber = false;
  }

  function resetIfErrorOrEvaluated(keepResult = false) {
    if (state.error) {
      clearAll();
      return;
    }
    if (state.justEvaluated && !keepResult) {
      state.tokens = [];
      state.currentInput = "0";
      state.hasTypedNumber = false;
      state.justEvaluated = false;
    }
  }

  // ---------- Calculator Actions ----------
  function clearAll() {
    state.tokens = [];
    state.currentInput = "0";
    state.hasTypedNumber = false;
    state.justEvaluated = false;
    state.lastRepeatOp = null;
    state.error = null;
    expressionDisplay.textContent = "";
    render();
  }

  function inputDigit(digit) {
    resetIfErrorOrEvaluated(false);

    const lastToken = state.tokens[state.tokens.length - 1];
    if (lastToken && (lastToken.type === "const" || (lastToken.type === "paren" && lastToken.value === ")"))) {
      state.tokens.push({ type: "op", value: "*" });
    }

    if (!state.hasTypedNumber) {
      state.currentInput = digit === "." ? "0." : digit;
      state.hasTypedNumber = true;
      render();
      return;
    }

    if (digit === "." && state.currentInput.includes(".")) {
      return;
    }

    const rawDigits = state.currentInput.replace(/[-.]/g, "");
    if (rawDigits.length >= MAX_INPUT_LENGTH) {
      return;
    }

    if (state.currentInput === "0" && digit !== ".") {
      state.currentInput = digit;
    } else if (state.currentInput === "-0" && digit !== ".") {
      state.currentInput = `-${digit}`;
    } else {
      state.currentInput += digit;
    }
    render();
  }

  function inputOperator(op) {
    if (state.error) {
      clearAll();
    }

    if (state.justEvaluated) {
      state.tokens = [{ type: "number", value: String(state.lastResult) }];
      state.justEvaluated = false;
      state.hasTypedNumber = false;
    } else {
      commitCurrentNumber();
    }

    if (state.tokens.length === 0) {
      if (op === "-") {
        state.tokens.push({ type: "op", value: "-" });
        state.lastRepeatOp = null;
        render();
        return;
      }
      state.tokens.push({ type: "number", value: "0" });
    }

    const last = state.tokens[state.tokens.length - 1];
    if (last.type === "op") {
      if (state.tokens.length === 1 && op !== "-") {
        state.tokens = [{ type: "number", value: "0" }, { type: "op", value: op }];
      } else {
        last.value = op;
      }
    } else if (last.type === "paren" && last.value === "(") {
      if (op === "-") {
        state.tokens.push({ type: "op", value: op });
      }
      render();
      return;
    } else {
      state.tokens.push({ type: "op", value: op });
    }

    state.lastRepeatOp = null;
    render();
  }

  function inputParenthesis(paren) {
    if (state.error) clearAll();

    if (paren === "(") {
      if (state.justEvaluated) {
        state.tokens = [];
        state.justEvaluated = false;
      }
      commitCurrentNumber();
      const last = state.tokens[state.tokens.length - 1];
      if (last && (isValueToken(last))) {
        state.tokens.push({ type: "op", value: "*" });
      }
      state.tokens.push({ type: "paren", value: "(" });
    } else {
      const openCount = state.tokens.filter((t) => t.type === "paren" && t.value === "(").length;
      const closeCount = state.tokens.filter((t) => t.type === "paren" && t.value === ")").length;
      if (openCount <= closeCount) return;

      commitCurrentNumber();
      const last = state.tokens[state.tokens.length - 1];
      if (last && last.type !== "op" && !(last.type === "paren" && last.value === "(")) {
        state.tokens.push({ type: "paren", value: ")" });
      }
    }
    render();
  }

  function inputFunction(fnName) {
    if (state.error) clearAll();

    if (state.justEvaluated) {
      const prevVal = String(state.lastResult);
      state.tokens = [
        { type: "fn", value: fnName },
        { type: "paren", value: "(" },
        { type: "number", value: prevVal },
        { type: "paren", value: ")" },
      ];
      state.justEvaluated = false;
      evaluateExpression(true);
      return;
    }

    commitCurrentNumber();
    const last = state.tokens[state.tokens.length - 1];
    if (last && isValueToken(last)) {
      state.tokens.push({ type: "op", value: "*" });
    }
    state.tokens.push({ type: "fn", value: fnName });
    state.tokens.push({ type: "paren", value: "(" });
    render();
  }

  function inputConstant(constName) {
    if (state.error) clearAll();

    if (state.justEvaluated) {
      state.tokens = [];
      state.justEvaluated = false;
    }
    commitCurrentNumber();
    const last = state.tokens[state.tokens.length - 1];
    if (last && isValueToken(last)) {
      state.tokens.push({ type: "op", value: "*" });
    }
    state.tokens.push({ type: "const", value: constName });
    render();
  }

  function applyUnaryImmediate(transformFn, labelFn) {
    if (state.error) return;
    const val = getActiveNumericValue();
    if (val === null) return;

    try {
      const result = cleanFloat(transformFn(val));
      if (!Number.isFinite(result)) throw new Error("Overflow");

      if (state.justEvaluated || state.tokens.length === 0) {
        const exprText = labelFn(formatNumber(val));
        state.lastResult = result;
        state.currentInput = String(result);
        state.hasTypedNumber = false;
        state.justEvaluated = true;
        state.tokens = [];
        expressionDisplay.textContent = `${exprText} =`;
        addHistory(exprText, result);
      } else {
        state.currentInput = String(result);
        state.hasTypedNumber = true;
      }
    } catch (err) {
      state.error = err.message || "Error";
    }
    render();
  }

  function handlePercent() {
    if (state.error) return;
    const currentVal = getActiveNumericValue();
    if (currentVal === null) return;

    const last = state.tokens[state.tokens.length - 1];
    if (
      state.hasTypedNumber &&
      state.tokens.length >= 2 &&
      last &&
      last.type === "op" &&
      (last.value === "+" || last.value === "-")
    ) {
      try {
        const base = evaluateTokens(state.tokens.slice(0, -1));
        const pctVal = cleanFloat((base * currentVal) / 100);
        state.currentInput = String(pctVal);
        state.hasTypedNumber = true;
        render();
        return;
      } catch {
        // Fallback to simple divide by 100
      }
    }

    const simplePct = cleanFloat(currentVal / 100);
    if (state.justEvaluated || state.tokens.length === 0) {
      state.lastResult = simplePct;
      state.currentInput = String(simplePct);
      state.hasTypedNumber = true;
      state.justEvaluated = false;
    } else {
      state.currentInput = String(simplePct);
      state.hasTypedNumber = true;
    }
    render();
  }

  function handleNegate() {
    if (state.error) return;

    if (state.justEvaluated) {
      const negated = cleanFloat(-state.lastResult);
      state.lastResult = negated;
      state.currentInput = String(negated);
      state.hasTypedNumber = true;
      state.justEvaluated = false;
      state.tokens = [];
      render();
      return;
    }

    if (!state.hasTypedNumber) {
      state.currentInput = "-0";
      state.hasTypedNumber = true;
    } else if (state.currentInput.startsWith("-")) {
      state.currentInput = state.currentInput.slice(1);
    } else {
      state.currentInput = `-${state.currentInput}`;
    }
    render();
  }

  function handleBackspace() {
    if (state.error) {
      clearAll();
      return;
    }

    if (state.justEvaluated) {
      state.justEvaluated = false;
      state.tokens = [];
      state.currentInput = "0";
      state.hasTypedNumber = false;
      expressionDisplay.textContent = "";
      render();
      return;
    }

    if (state.hasTypedNumber) {
      if (state.currentInput.length <= 1 || (state.currentInput.length === 2 && state.currentInput.startsWith("-"))) {
        state.currentInput = "0";
        state.hasTypedNumber = false;
      } else {
        state.currentInput = state.currentInput.slice(0, -1);
      }
      render();
      return;
    }

    if (state.tokens.length > 0) {
      const popped = state.tokens.pop();
      if (popped.type === "paren" && popped.value === "(") {
        const prev = state.tokens[state.tokens.length - 1];
        if (prev && prev.type === "fn") {
          state.tokens.pop();
        }
      } else if (popped.type === "number") {
        state.currentInput = popped.value;
        state.hasTypedNumber = true;
      }
      render();
    }
  }

  function evaluateExpression(recordHistory = true) {
    if (state.error) {
      clearAll();
      return;
    }

    if (state.justEvaluated && state.lastRepeatOp && !state.hasTypedNumber) {
      const repeatTokens = [
        { type: "number", value: String(state.lastResult) },
        { type: "op", value: state.lastRepeatOp.op },
        state.lastRepeatOp.operand,
      ];
      try {
        const res = evaluateTokens(repeatTokens);
        const exprText = tokensToString(repeatTokens);
        state.lastResult = res;
        state.currentInput = String(res);
        expressionDisplay.textContent = `${exprText} =`;
        if (recordHistory) addHistory(exprText, res);
      } catch (err) {
        state.error = err.message || "Error";
      }
      render();
      return;
    }

    const fullTokens = buildFullTokens();
    if (fullTokens.length === 0) {
      render();
      return;
    }

    // Trim trailing binary operator if user hits '=' right after an operator
    while (fullTokens.length > 0 && fullTokens[fullTokens.length - 1].type === "op") {
      fullTokens.pop();
    }
    if (fullTokens.length === 0) return;

    // Capture repeat operation for classic '=' repetition (e.g., 5 + 3 = = =)
    if (fullTokens.length >= 3) {
      const lastTok = fullTokens[fullTokens.length - 1];
      const opTok = fullTokens[fullTokens.length - 2];
      if (opTok.type === "op" && (lastTok.type === "number" || lastTok.type === "const")) {
        state.lastRepeatOp = { op: opTok.value, operand: lastTok };
      } else {
        state.lastRepeatOp = null;
      }
    } else {
      state.lastRepeatOp = null;
    }

    const displayTokens = tokenizeForEval(fullTokens);
    const exprText = tokensToString(displayTokens);

    try {
      const result = evaluateTokens(fullTokens);
      state.lastResult = result;
      state.currentInput = String(result);
      state.hasTypedNumber = false;
      state.justEvaluated = true;
      state.tokens = [];
      expressionDisplay.textContent = `${exprText} =`;
      if (recordHistory) {
        addHistory(exprText, result);
      }
    } catch (err) {
      state.error = err.message || "Error";
      expressionDisplay.textContent = exprText;
    }

    render();
  }

  // ---------- Memory Actions ----------
  function handleMemory(action) {
    if (state.error && action !== "mc") return;
    const current = getActiveNumericValue() ?? 0;

    switch (action) {
      case "mc":
        state.memory = 0;
        state.hasMemory = false;
        break;
      case "mr":
        if (!state.hasMemory) return;
        if (state.justEvaluated) {
          state.tokens = [];
          state.justEvaluated = false;
        }
        state.currentInput = String(state.memory);
        state.hasTypedNumber = true;
        break;
      case "m-plus":
        state.memory = cleanFloat(state.memory + current);
        state.hasMemory = true;
        state.justEvaluated = true;
        state.lastResult = current;
        break;
      case "m-minus":
        state.memory = cleanFloat(state.memory - current);
        state.hasMemory = true;
        state.justEvaluated = true;
        state.lastResult = current;
        break;
      case "ms":
        state.memory = cleanFloat(current);
        state.hasMemory = true;
        state.justEvaluated = true;
        state.lastResult = current;
        break;
    }

    saveState();
    render();
  }

  // ---------- History ----------
  function addHistory(expr, result) {
    const formattedResult = formatNumber(result);
    state.history.unshift({
      expr,
      result: formattedResult,
      raw: result,
    });
    if (state.history.length > MAX_HISTORY) {
      state.history.length = MAX_HISTORY;
    }
    saveState();
    renderHistory();
  }

  function renderHistory() {
    historyList.innerHTML = "";
    const hasItems = state.history.length > 0;
    historyEmpty.hidden = hasItems;
    clearHistoryBtn.disabled = !hasItems;

    for (const item of state.history) {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item";
      btn.innerHTML = `<span class="history-expr"></span><span class="history-res"></span>`;
      btn.querySelector(".history-expr").textContent = `${item.expr} =`;
      btn.querySelector(".history-res").textContent = item.result;

      btn.addEventListener("click", () => {
        state.error = null;
        state.tokens = [];
        state.currentInput = String(item.raw);
        state.lastResult = item.raw;
        state.hasTypedNumber = true;
        state.justEvaluated = false;
        expressionDisplay.textContent = "";
        toggleHistory(false);
        render();
      });

      li.appendChild(btn);
      historyList.appendChild(li);
    }
  }

  function toggleHistory(forceState) {
    state.historyOpen = typeof forceState === "boolean" ? forceState : !state.historyOpen;
    historyPanel.hidden = !state.historyOpen;
    historyToggle.classList.toggle("active", state.historyOpen);
    historyToggle.setAttribute("aria-expanded", String(state.historyOpen));
  }

  // ---------- Mode & Theme ----------
  function setMode(mode) {
    state.mode = mode;
    const isSci = mode === "scientific";
    scientificPanel.hidden = !isSci;
    appShell.classList.toggle("scientific-active", isSci);
    angleBadge.hidden = !isSci;

    modeButtons.forEach((btn) => {
      const active = btn.dataset.mode === mode;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", String(active));
    });

    saveState();
    render();
  }

  function toggleTheme() {
    state.theme = state.theme === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    themeToggle.setAttribute(
      "aria-label",
      state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
    );
    saveState();
  }

  function toggleAngleUnit() {
    state.angleUnit = state.angleUnit === "DEG" ? "RAD" : "DEG";
    angleToggleBtn.textContent = state.angleUnit;
    angleBadge.textContent = state.angleUnit;
    saveState();
    render();
  }

  // ---------- Rendering ----------
  function computeLivePreview() {
    if (state.error || state.justEvaluated) return "";
    const fullTokens = buildFullTokens();
    if (fullTokens.length < 2) return "";
    const hasOperatorOrFn = fullTokens.some((t) => t.type === "op" || t.type === "fn");
    if (!hasOperatorOrFn) return "";

    try {
      const val = evaluateTokens(fullTokens);
      return `= ${formatNumber(val)}`;
    } catch {
      return "";
    }
  }

  function render() {
    // Memory indicators
    memoryBadge.hidden = !state.hasMemory;
    memoryButtons.forEach((btn) => {
      const act = btn.dataset.action;
      if (act === "mc" || act === "mr") {
        btn.disabled = !state.hasMemory;
      }
    });

    // Angle unit display
    angleToggleBtn.textContent = state.angleUnit;
    angleBadge.textContent = state.angleUnit;

    // Expression line
    if (!state.justEvaluated && !state.error) {
      expressionDisplay.textContent = tokensToString(state.tokens);
    }

    // Active operator highlight
    const lastToken = state.tokens[state.tokens.length - 1];
    document.querySelectorAll(".key-op").forEach((btn) => {
      const isActive = !state.hasTypedNumber && lastToken && lastToken.type === "op" && lastToken.value === btn.dataset.op;
      btn.classList.toggle("is-active", Boolean(isActive));
    });

    // Main Result Display
    let displayText;
    resultDisplay.classList.remove("is-medium", "is-small", "is-error");

    if (state.error) {
      displayText = state.error;
      resultDisplay.classList.add("is-error");
    } else if (state.hasTypedNumber) {
      displayText = formatInputString(state.currentInput);
    } else if (state.justEvaluated) {
      displayText = formatNumber(state.lastResult);
    } else if (state.tokens.length > 0) {
      const last = state.tokens[state.tokens.length - 1];
      if (last.type === "const") {
        displayText = last.value === "pi" ? "π" : "e";
      } else if (last.type === "paren" && last.value === "(") {
        displayText = "0";
      } else {
        const prevVal = [...state.tokens].reverse().find((t) => t.type === "number" || t.type === "const");
        if (!prevVal) {
          displayText = "0";
        } else {
          displayText = prevVal.type === "const"
            ? (prevVal.value === "pi" ? "π" : "e")
            : formatInputString(prevVal.value);
        }
      }
    } else {
      displayText = "0";
    }

    if (!state.error) {
      if (displayText.length > 15) {
        resultDisplay.classList.add("is-small");
      } else if (displayText.length > 10) {
        resultDisplay.classList.add("is-medium");
      }
    }

    resultDisplay.textContent = displayText;
    resultDisplay.scrollLeft = resultDisplay.scrollWidth;
    expressionDisplay.scrollLeft = expressionDisplay.scrollWidth;

    // Live Preview
    previewDisplay.textContent = computeLivePreview();
  }

  // ---------- Event Binding ----------
  keypadContainer.addEventListener("click", (event) => {
    const btn = event.target.closest("button");
    if (!btn) return;

    if (btn.dataset.digit !== undefined) {
      inputDigit(btn.dataset.digit);
    } else if (btn.dataset.op !== undefined) {
      inputOperator(btn.dataset.op);
    } else if (btn.dataset.fn !== undefined) {
      inputFunction(btn.dataset.fn);
    } else if (btn.dataset.const !== undefined) {
      inputConstant(btn.dataset.const);
    } else if (btn.dataset.token !== undefined) {
      inputParenthesis(btn.dataset.token);
    } else if (btn.dataset.action !== undefined) {
      const action = btn.dataset.action;
      if (["mc", "mr", "m-plus", "m-minus", "ms"].includes(action)) {
        handleMemory(action);
        return;
      }
      switch (action) {
        case "clear":
          clearAll();
          break;
        case "backspace":
          handleBackspace();
          break;
        case "percent":
          handlePercent();
          break;
        case "negate":
          handleNegate();
          break;
        case "equals":
          evaluateExpression(true);
          break;
        case "angle-toggle":
          toggleAngleUnit();
          break;
        case "square":
          applyUnaryImmediate((x) => x * x, (s) => `(${s})²`);
          break;
        case "reciprocal":
          applyUnaryImmediate(
            (x) => {
              if (x === 0) throw new Error("Cannot divide by zero");
              return 1 / x;
            },
            (s) => `1/(${s})`
          );
          break;
        case "factorial":
          applyUnaryImmediate(computeFactorial, (s) => `${s}!`);
          break;
      }
    }
  });

  modeButtons.forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });

  themeToggle.addEventListener("click", toggleTheme);
  historyToggle.addEventListener("click", () => toggleHistory());
  clearHistoryBtn.addEventListener("click", () => {
    state.history = [];
    saveState();
    renderHistory();
  });

  function flashKey(selector) {
    const el = document.querySelector(selector);
    if (!el) return;
    el.classList.add("is-pressed");
    setTimeout(() => el.classList.remove("is-pressed"), 110);
  }

  document.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    const { key } = event;

    if (/^[0-9.]$/.test(key)) {
      event.preventDefault();
      inputDigit(key);
      flashKey(`[data-digit="${key}"]`);
    } else if (["+", "-", "*", "/", "^"].includes(key)) {
      event.preventDefault();
      inputOperator(key);
      flashKey(`[data-op="${key}"]`);
    } else if (key === "(" || key === ")") {
      if (state.mode === "scientific") {
        event.preventDefault();
        inputParenthesis(key);
        flashKey(`[data-token="${key}"]`);
      }
    } else if (key === "Enter" || key === "=") {
      event.preventDefault();
      evaluateExpression(true);
      flashKey('[data-action="equals"]');
    } else if (key === "Backspace") {
      event.preventDefault();
      handleBackspace();
      flashKey('[data-action="backspace"]');
    } else if (key === "Escape" || key === "Delete") {
      event.preventDefault();
      if (state.historyOpen) {
        toggleHistory(false);
      } else {
        clearAll();
        flashKey('[data-action="clear"]');
      }
    } else if (key === "%") {
      event.preventDefault();
      handlePercent();
      flashKey('[data-action="percent"]');
    } else if (key.toLowerCase() === "h") {
      event.preventDefault();
      toggleHistory();
    } else if (key.toLowerCase() === "t") {
      event.preventDefault();
      toggleTheme();
    }
  });

  // ---------- Initialization ----------
  loadState();
  document.documentElement.setAttribute("data-theme", state.theme);
  themeToggle.setAttribute(
    "aria-label",
    state.theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
  );
  setMode(state.mode);
  renderHistory();
  render();
})();
