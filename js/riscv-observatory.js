(function () {
  'use strict';

  var root = document.getElementById('riscv-observatory');
  if (!root) return;

  var stages = ['IF', 'ID', 'EX', 'MEM', 'WB'];
  var state = {
    events: [],
    index: 0,
    timer: null,
    playing: false,
    delay: 1000,
    tokenHistory: [],
    lastBubbleIndex: -1
  };
  var exampleAssembly = [
    'addi x1, x0, 3',
    'addi x2, x0, 4',
    'add x3, x1, x2',
    'sw x3, 0(x0)',
    'lw x4, 0(x0)',
    'addi x5, x4, 1',
    'ebreak'
  ].join('\n');
  var $ = function (selector) { return root.querySelector(selector); };

  var ui = {
    status: $('#rv-status'),
    play: $('#rv-play'),
    step: $('#rv-step'),
    nextInstruction: $('#rv-next-instruction'),
    reset: $('#rv-reset'),
    speed: $('#rv-speed'),
    speedLabel: $('#rv-speed-label'),
    assembly: $('#rv-assembly'),
    assemblyRun: $('#rv-assembly-run'),
    assemblyExample: $('#rv-assembly-example'),
    assemblyStatus: $('#rv-assembly-status'),
    cycle: $('#rv-cycle'),
    pc: $('#rv-pc'),
    currentPc: $('#rv-current-pc'),
    op: $('#rv-op'),
    regFlow: $('#rv-reg-flow'),
    alu: $('#rv-alu'),
    mem: $('#rv-mem'),
    wb: $('#rv-wb'),
    bus: $('#rv-bus'),
    busReadout: $('.rv-bus-readout'),
    token: $('#rv-data-token'),
    tokenLabel: $('#rv-token-label'),
    trail: root.querySelectorAll('.rv-token-ghost'),
    bubbles: $('#rv-bubbles'),
    stage: $('#rv-stage'),
    instruction: $('#rv-instruction-detail'),
    instructionTop: $('#rv-instruction'),
    note: $('#rv-note'),
    stages: root.querySelectorAll('.rv-stage-cell'),
    phases: root.querySelectorAll('.rv-phase-step'),
    registers: $('#rv-registers'),
    log: $('#rv-log'),
    commitLog: $('#rv-commit-log'),
    source: $('#rv-source'),
    instructionCount: $('#rv-instruction-count')
  };

  function registerNumber(name) {
    if (typeof name === 'number') return name;
    var match = String(name || '').match(/x(\d+)/i);
    return match ? Number(match[1]) : -1;
  }

  function hex(value) {
    var number = Number(value) || 0;
    return '0x' + (number >>> 0).toString(16).padStart(8, '0');
  }

  function makeRegisters() {
    for (var i = 0; i < 32; i += 1) {
      var cell = document.createElement('div');
      cell.className = 'rv-register is-zero';
      cell.dataset.reg = 'x' + i;
      cell.innerHTML = '<span>x' + i + '</span><strong>0x00000000</strong>';
      ui.registers.appendChild(cell);
    }
  }

  function busText(item, stage) {
    if (item.memory) return item.memory;
    if (item.alu) return 'ALU: ' + item.alu;
    if (stage === 'IF') return 'PC → Instruction Memory';
    if (stage === 'ID') return 'Instruction → Decoder / Register File';
    if (stage === 'EX') return 'Operands → ALU';
    if (stage === 'MEM') return 'Data Memory transaction';
    if (stage === 'WB') return item.write ? item.write.reg + ' ← ' + item.write.value : 'No register write';
    return 'Pipeline idle';
  }

  function buildEvents(raw) {
    var program = raw.program || [];
    var registers = Array(32).fill(0);
    var events = [];
    var globalCycle = 0;

    program.forEach(function (item, instructionIndex) {
      stages.forEach(function (currentStage, stageIndex) {
        var writeback = currentStage === 'WB' && item.write ? item.write : null;
        if (writeback && Array.isArray(item.registers)) {
          registers = item.registers.slice();
        } else if (writeback) {
          registers[registerNumber(writeback.reg)] = Number(writeback.value) || 0;
        }
        var pipeline = stages.map(function (_, index) { return index === stageIndex ? item : null; });
        events.push({
          cycle: instructionIndex + 1,
          subCycle: stageIndex + 1,
          globalCycle: globalCycle + 1,
          pc: item.pc,
          instruction: item.instruction,
          op: item.op,
          stage: currentStage,
          stageIndex: stageIndex,
          pipeline: pipeline,
          registers: registers.slice(),
          writeback: writeback,
          destination: item.write ? item.write.reg : null,
          memory: item.memory || '',
          bus: busText(item, currentStage),
          note: writeback ? '写回 ' + writeback.reg + ' = ' + writeback.value : item.note
        });
        globalCycle += 1;
      });
    });
    return events;
  }

  function normalizeTrace(raw) {
    if (Array.isArray(raw)) return { source: 'trace array', events: raw };
    if (raw.events) return { source: raw.source || 'trace events', events: raw.events };
    var program = raw.program || [];
    if (window.HinkinRV32I && raw.execute !== false) {
      var executed = window.HinkinRV32I.run(program);
      return { source: raw.source || 'RV32I program trace', events: buildEvents({program: executed}) };
    }
    return { source: raw.source || 'RV32I program trace', events: buildEvents({program: program}) };
  }

  function renderRegisters(values, writeback, destination) {
    var changed = registerNumber(writeback && writeback.reg);
    var target = registerNumber(destination);
    ui.registers.querySelectorAll('.rv-register').forEach(function (cell, index) {
      var value = values && values[index] !== undefined ? values[index] : 0;
      cell.querySelector('strong').textContent = hex(value);
      cell.classList.toggle('is-zero', value === 0);
      cell.classList.toggle('is-changed', index === changed);
      cell.classList.toggle('is-target', index === target && index !== changed);
    });
  }

  function renderPipeline(event) {
    ui.stages.forEach(function (cell, index) {
      var item = event.pipeline && event.pipeline[index];
      var text = item ? item.instruction : '—';
      cell.querySelector('strong').textContent = text;
      cell.classList.toggle('is-current', index === event.stageIndex);
    });
  }

  function renderLog() {
    var first = Math.floor(state.index / stages.length) * stages.length;
    var last = Math.min(first + stages.length - 1, state.events.length - 1);
    ui.log.innerHTML = '';
    for (var i = first; i <= last; i += 1) {
      var event = state.events[i];
      var line = document.createElement('div');
      var status = i < state.index ? 'DONE' : (i === state.index ? 'NOW' : 'WAIT');
      line.className = 'rv-log-line' + (i === state.index ? ' is-latest' : '') + (i < state.index ? ' is-done' : '');
      line.innerHTML = '<span class="rv-log-cycle">' + String(event.cycle).padStart(2, '0') + '.' + event.subCycle + '</span>' +
        '<span class="rv-log-stage">' + event.stage + '</span>' +
        '<span>' + status + '</span>' +
        '<span>' + event.bus + '</span>';
      ui.log.appendChild(line);
    }
    ui.log.scrollTop = ui.log.scrollHeight;

    ui.commitLog.innerHTML = '';
    var committed = [];
    for (var j = 0; j <= state.index; j += 1) {
      var completed = state.events[j];
      if (completed.stage === 'WB') committed.push(completed);
    }
    if (!committed.length) {
      ui.commitLog.innerHTML = '<div class="rv-log-empty">还没有指令完成写回</div>';
      return;
    }
    committed.slice(-6).forEach(function (completed) {
      var commitLine = document.createElement('div');
      commitLine.className = 'rv-commit-line';
      commitLine.innerHTML = '<span>✓</span><code>' + completed.instruction + '</code><strong>' +
        (completed.writeback ? completed.writeback.reg + ' = ' + completed.writeback.value : 'COMMIT') + '</strong>';
      ui.commitLog.appendChild(commitLine);
    });
  }

  function renderPhase(event) {
    ui.phases.forEach(function (phase, index) {
      phase.classList.toggle('is-done', index < event.stageIndex);
      phase.classList.toggle('is-current', index === event.stageIndex);
    });
  }

  function emitBubbles(position) {
    if (!ui.bubbles) return;
    var bubbleOffsets = [[-12, -8], [9, -5], [-4, 11], [14, 8]];
    bubbleOffsets.forEach(function (offset, index) {
      var bubble = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      bubble.classList.add('rv-bubble');
      bubble.setAttribute('cx', position[0]);
      bubble.setAttribute('cy', position[1]);
      bubble.setAttribute('r', index % 2 ? '3' : '2');
      bubble.style.setProperty('--bubble-dx', offset[0] + 'px');
      bubble.style.setProperty('--bubble-dy', offset[1] + 'px');
      bubble.style.animationDelay = index * 45 + 'ms';
      ui.bubbles.appendChild(bubble);
      window.setTimeout(function () {
        if (bubble.parentNode) bubble.parentNode.removeChild(bubble);
      }, 1200);
    });
  }

  function moveToken(event) {
    var tokenPositions = {
      IF: [90, 115],
      ID: [440, 115],
      EX: [825, 105],
      MEM: [1010, 105],
      WB: [1185, 262]
    };
    var tokenPosition = tokenPositions[event.stage] || tokenPositions.IF;
    state.tokenHistory.unshift(tokenPosition);
    state.tokenHistory = state.tokenHistory.slice(0, 4);
    ui.trail.forEach(function (ghost, index) {
      var ghostPosition = state.tokenHistory[index + 1] || tokenPosition;
      ghost.setAttribute('transform', 'translate(' + ghostPosition[0] + ' ' + ghostPosition[1] + ')');
      ghost.style.opacity = String(Math.max(0.08, 0.28 - index * 0.07));
    });
    ui.token.setAttribute('transform', 'translate(' + tokenPosition[0] + ' ' + tokenPosition[1] + ')');
    ui.tokenLabel.textContent = event.stage + ' · ' + (event.op || 'data');
    if (state.lastBubbleIndex !== state.index) {
      state.lastBubbleIndex = state.index;
      emitBubbles(tokenPosition);
    }
  }

  function render() {
    var event = state.events[state.index];
    if (!event) return;
    var activeNodes = root.querySelectorAll('.rv-hw-block, .rv-node');
    activeNodes.forEach(function (node) { node.classList.remove('is-active', 'is-write'); });

    var nodeByStage = {
      IF: ['pc', 'imem', 'ifid'],
      ID: ['ifid', 'control', 'regs', 'immgen'],
      EX: ['regs', 'immgen', 'aluctrl', 'alu', 'branch'],
      MEM: ['alu', 'mem', 'memwb'],
      WB: ['memwb', 'wbmux', 'regs']
    };
    (nodeByStage[event.stage] || []).forEach(function (nodeName) {
      var node = root.querySelector('[data-node="' + nodeName + '"]');
      if (node) node.classList.add('is-active');
    });
    if (event.writeback) {
      var regNode = root.querySelector('[data-node="regs"]');
      if (regNode) regNode.classList.add('is-write');
    }

    ui.cycle.textContent = String(event.cycle).padStart(2, '0') + '.' + event.subCycle;
    ui.pc.textContent = event.pc;
    ui.currentPc.textContent = event.pc;
    ui.op.textContent = event.op || '—';
    ui.stage.textContent = event.stage;
    ui.instruction.textContent = event.instruction;
    if (ui.instructionTop) ui.instructionTop.textContent = event.instruction;
    ui.note.textContent = event.note || '—';
    ui.bus.textContent = event.bus || '—';
    ui.busReadout.classList.remove('is-pulsing');
    void ui.busReadout.offsetWidth;
    ui.busReadout.classList.add('is-pulsing');
    ui.alu.textContent = event.op === 'ADD' || event.op === 'ADDI' ? (event.pipeline && event.pipeline[event.stageIndex] && event.pipeline[event.stageIndex].alu) || 'ACTIVE' : 'WAIT';
    ui.mem.textContent = event.memory || (event.op === 'LOAD' || event.op === 'STORE' ? 'ACTIVE' : 'IDLE');
    ui.wb.textContent = event.writeback ? event.writeback.reg + ' ← ' + event.writeback.value : '—';
    ui.regFlow.textContent = event.writeback ? event.writeback.reg + ' ← data' : 'read / wait';
    ui.instructionCount.textContent = Math.ceil(state.events.length / stages.length);
    ui.source.textContent = root.dataset.traceSource || 'trace';

    renderPipeline(event);
    renderRegisters(event.registers || [], event.writeback, event.destination);
    renderPhase(event);
    renderLog();

    ui.status.textContent = 'CYCLE ' + String(event.cycle).padStart(2, '0') + '.' + event.subCycle + ' · ' + event.stage;
    moveToken(event);
  }

  function stop() {
    state.playing = false;
    if (state.timer) window.clearInterval(state.timer);
    state.timer = null;
    ui.play.textContent = '▶ 播放';
  }

  function stepStage() {
    if (!state.events.length) return;
    if (state.index < state.events.length - 1) {
      state.index += 1;
      render();
    } else {
      stop();
    }
  }

  function stepInstruction() {
    if (!state.events.length) return;
    var nextInstructionIndex = (Math.floor(state.index / stages.length) + 1) * stages.length;
    if (nextInstructionIndex < state.events.length) {
      state.index = nextInstructionIndex;
      render();
    } else {
      stop();
    }
  }

  function resetAnimation() {
    state.tokenHistory = [];
    state.lastBubbleIndex = -1;
    if (ui.bubbles) ui.bubbles.innerHTML = '';
  }

  function loadExecutedProgram(executed, sourceLabel) {
    stop();
    state.events = buildEvents({program: executed});
    state.index = 0;
    root.dataset.traceSource = sourceLabel;
    resetAnimation();
    render();
  }

  function runAssembly() {
    if (!window.HinkinRV32I || !window.HinkinRV32I.parse) return;
    try {
      var program = window.HinkinRV32I.parse(ui.assembly.value);
      var executed = window.HinkinRV32I.run(program);
      if (!executed.length) throw new Error('没有执行到任何指令');
      loadExecutedProgram(executed, 'custom assembly');
      var writes = executed.filter(function (item) { return item.write; });
      var lastWrite = writes.length ? '；最后写回 ' + writes[writes.length - 1].write.reg + ' = ' + writes[writes.length - 1].write.value : '；没有寄存器写回';
      ui.assemblyStatus.classList.remove('is-error');
      ui.assemblyStatus.textContent = '已执行 ' + executed.length + ' 条指令' + lastWrite + '；点击“下一阶段”观察寄存器写回';
    } catch (error) {
      ui.assemblyStatus.classList.add('is-error');
      ui.assemblyStatus.textContent = '汇编错误：' + error.message;
    }
  }

  function play() {
    if (state.playing) {
      stop();
      return;
    }
    if (!state.events.length) return;
    if (state.index >= state.events.length - 1) state.index = 0;
    if (state.index === 0) {
      resetAnimation();
      render();
    }
    state.playing = true;
    ui.play.textContent = 'Ⅱ 暂停';
    state.timer = window.setInterval(stepStage, state.delay);
  }

  function reset() {
    stop();
    state.index = 0;
    resetAnimation();
    if (state.events.length) render();
  }

  function loadTrace() {
    var source = root.dataset.traceSrc;
    ui.status.textContent = 'LOADING TRACE';
    fetch(source).then(function (response) {
      if (!response.ok) throw new Error('trace not found');
      return response.json();
    }).then(function (raw) {
      var normalized = normalizeTrace(raw);
      state.events = normalized.events;
      root.dataset.traceSource = normalized.source;
      ui.status.textContent = 'TRACE READY';
      resetAnimation();
      render();
    }).catch(function () {
      var fallback = {
        source: 'built-in fallback',
        program: [
          {pc: '0x0000', instruction: 'addi x1, x0, 1', op: 'ADDI', write: {reg: 'x1', value: 1}, alu: '0 + 1 = 1', note: '内置 fallback trace'},
          {pc: '0x0004', instruction: 'addi x2, x0, 2', op: 'ADDI', write: {reg: 'x2', value: 2}, alu: '0 + 2 = 2', note: '继续执行'},
          {pc: '0x0008', instruction: 'add x3, x1, x2', op: 'ADD', write: {reg: 'x3', value: 3}, alu: '1 + 2 = 3', note: 'ALU 完成加法'},
          {pc: '0x000c', instruction: 'ebreak', op: 'TRAP', note: '观测结束'}
        ]
      };
      var normalized = normalizeTrace(fallback);
      state.events = normalized.events;
      root.dataset.traceSource = normalized.source;
      ui.status.textContent = 'FALLBACK TRACE';
      resetAnimation();
      render();
    });
  }

  ui.play.addEventListener('click', play);
  ui.step.addEventListener('click', stepStage);
  ui.nextInstruction.addEventListener('click', stepInstruction);
  ui.reset.addEventListener('click', reset);
  ui.assemblyRun.addEventListener('click', runAssembly);
  ui.assemblyExample.addEventListener('click', function () {
    ui.assembly.value = exampleAssembly;
    ui.assemblyStatus.classList.remove('is-error');
    ui.assemblyStatus.textContent = '示例已恢复，点击“装载并执行”';
    ui.assembly.focus();
  });
  ui.speed.addEventListener('input', function () {
    state.delay = Number(ui.speed.value);
    ui.speedLabel.textContent = state.delay + 'ms';
    if (state.playing) {
      stop();
      play();
    }
  });

  makeRegisters();
  ui.speedLabel.textContent = state.delay + 'ms';
  loadTrace();
}());
