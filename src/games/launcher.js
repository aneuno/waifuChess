import { showModal, closeModal, toast } from "../main.js";
import { supabase } from "../supabase.js";
import { getUser } from "../services/auth.js";
import { Chess } from "https://esm.sh/chess.js@1.4.0";
import { joinRoom } from "../services/rooms.js";
import { getDefaultChessSkin, getDefaultCardAppearance, getRoomChessSkins } from "../services/cosmetics.js";
import { connectChessRoom } from "../services/chess-realtime.js";
import { avatarMarkup, openPlayerProfile } from "../profile-ui.js";

const PIECES = { wk:"♔",wq:"♕",wr:"♖",wb:"♗",wn:"♘",wp:"♙",bk:"♚",bq:"♛",br:"♜",bb:"♝",bn:"♞",bp:"♟" };
const files = "abcdefgh";
function playerProfileButton(userId, profile, fallback) {
  const name = profile?.username || fallback || "Player";
  if (!userId) return `<span class="game-player-profile">${avatarMarkup(profile, 26)}<span>${escape(name)}</span></span>`;
  return `<button class="game-player-profile" data-profile-id="${userId}">${avatarMarkup(profile, 26)}<span>${escape(name)}</span></button>`;
}
function bindProfileButtons() {
  document.querySelectorAll("#modalContent [data-profile-id]").forEach(button => {
    button.addEventListener("click", () => openPlayerProfile(button.dataset.profileId));
  });
}
let activeChannel = null;
let activeChessSocket = null;
let activeChessConnection = null;
let activeRoomId = null;
let presenceTimer = null;

async function requestChessLeave(socket) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  await new Promise(resolve => {
    let timeout;
    const finish = () => {
      clearTimeout(timeout);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("close", finish);
      resolve();
    };
    const onMessage = event => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === "leave_error") toast(message.error, "error");
        if (message.type === "left" || message.type === "leave_error") finish();
      } catch {}
    };
    socket.addEventListener("message", onMessage);
    socket.addEventListener("close", finish, { once: true });
    timeout = setTimeout(finish, 5000);
    try { socket.send(JSON.stringify({ type: "leave" })); }
    catch { finish(); }
  });
}

async function leaveActiveRoom(roomId = activeRoomId, notifyServer = true) {
  const leavingActiveRoom = activeRoomId === roomId;
  let socket = leavingActiveRoom ? activeChessSocket : null;

  if (leavingActiveRoom) {
    if (presenceTimer) clearInterval(presenceTimer);
    presenceTimer = null;
    activeRoomId = null;
    if (!socket && activeChessConnection) {
      try { socket = await activeChessConnection; } catch {}
    }
    if (socket) {
      activeChessSocket = null;
      if (notifyServer) await requestChessLeave(socket);
      try { socket.close(1000, "Player left"); } catch {}
    }
    activeChessConnection = null;

    if (activeChannel && supabase) {
      await supabase.removeChannel(activeChannel);
      activeChannel = null;
    }
  }

  if (roomId && supabase) {
    const { error } = await supabase.rpc("leave_game_room", { p_room_id: roomId });
    if (error) toast(error.message, "error");
  }
}

function startRoomPresence(roomId, useSupabaseHeartbeat = true) {
  if (presenceTimer) clearInterval(presenceTimer);
  presenceTimer = null;
  activeRoomId = roomId;
  if (!useSupabaseHeartbeat) return;

  const heartbeat = async () => {
    if (activeRoomId !== roomId || !supabase) return;
    const { error } = await supabase.rpc("room_heartbeat", { p_room_id: roomId });
    if (error) console.warn("Room heartbeat failed:", error.message);
  };

  heartbeat();
  presenceTimer = setInterval(heartbeat, 20000);
}

window.addEventListener("waifuchess:exit-game", () => {
  if (activeRoomId) void leaveActiveRoom(activeRoomId);
});

export async function launchGame(room) {
  if (activeRoomId && activeRoomId !== room.id) await leaveActiveRoom(activeRoomId);
  if (activeChannel) { await supabase?.removeChannel(activeChannel); activeChannel = null; }
  if (room.local_bot) return launchLocalGame(room.game_type);
  if (!supabase) return toast("Configure Supabase pour jouer en ligne.", "error");
  try {
    const user = await getUser();
    if (!user) return toast("Sign in to join a match.", "error");
    const { data:membership, error:mErr } = await supabase.from("room_players").select("seat").eq("room_id", room.id).eq("user_id", user.id).maybeSingle();
    if (mErr) throw mErr;
    if (!membership) await joinRoom(room.id);
    const { data:players, error:pErr } = await supabase.from("room_players").select("user_id,seat,profiles: user_id(username,avatar_url,provider_avatar_url)").eq("room_id", room.id).order("seat");
    if (pErr) throw pErr;
    const seat = players.find(p => p.user_id === user.id)?.seat ?? 0;
    const { data:state, error:sErr } = await supabase.from("game_states").select("*").eq("room_id", room.id).single();
    if (sErr) throw sErr;
    startRoomPresence(room.id, room.game_type !== "chess");
    let chessSkinsBySeat = {};
    if (room.game_type === "chess") {
      try { chessSkinsBySeat = await getRoomChessSkins(room.id); }
      catch (error) { console.warn("Unable to load room chess skins:",error.message); }
    }
    const cardAppearance = room.game_type === "war" ? await getDefaultCardAppearance() : null;
    if (room.game_type === "chess") renderChess({ room, state, seat, players, local:false, chessSkinsBySeat });
    else if (room.game_type === "tictactoe") renderTic({ room, state, seat, players, local:false });
    else renderWar({ room, state, seat, players, local:false, cardAppearance });
  } catch(e) { toast(e.message, "error"); }
}

function renderChess({room,state,seat,players,local,chessSkin=null,chessSkinsBySeat=null}) {
  const initialFen = state?.state?.fen;
  const chess = new Chess(initialFen && initialFen !== "start" ? initialFen : undefined);
  let selected = null, legal = [], busy = false;
  let stateVersion = Number(state?.version || 0);
  let matchReady = !!local;
  // A room UUID is random. Its first hex digit deterministically assigns
  // one of the two seats to White, so both clients always agree.
  const whiteSeat = local ? (Math.random() < 0.5 ? 0 : 1) : whiteSeatForRoom(room.id);
  const myColor = local ? (whiteSeat === 0 ? "w" : "b") : (seat === whiteSeat ? "w" : "b");
  const botColor = myColor === "w" ? "b" : "w";
  const playerSkinsBySeat = chessSkinsBySeat || (chessSkin ? {[seat]:chessSkin} : {});
  const whitePlayer = local ? null : players?.find(p=>p.seat===whiteSeat);
  const blackPlayer = local ? null : players?.find(p=>p.seat!==whiteSeat);
  const whiteName = local ? (myColor === "w" ? "You" : "Bot") : (whitePlayer?.profiles?.username || "Waiting…");
  const blackName = local ? (myColor === "b" ? "You" : "Bot") : (blackPlayer?.profiles?.username || "Waiting…");
  const isMyTurn = () => matchReady && chess.turn() === myColor;
  showModal(`<div class="game-top"><div><div class="eyebrow">CHESS · ${local ? "PRACTICE" : "MULTIPLAYER"}</div><h2>${escape(room.name || "Chess match")}</h2></div><button class="btn btn-ghost btn-small" id="exitGame">Exit</button></div><div class="game-layout"><div><div id="chessBoard" class="board"></div></div><aside class="game-side"><h3>PLAYERS</h3><div class="game-player-line"><span class="side-label white-side-label">WHITE</span>${playerProfileButton(whitePlayer?.user_id,whitePlayer?.profiles,whiteName)}</div><div class="game-player-line"><span class="side-label black-side-label">BLACK</span>${playerProfileButton(blackPlayer?.user_id,blackPlayer?.profiles,blackName)}</div><div class="game-status-line" id="chessStatus"></div>${local ? `<button class="btn btn-primary" id="resetChess">Restart</button>` : ""}</aside></div>`, "game-modal");
  bindProfileButtons();
  document.getElementById("exitGame").onclick = async()=>{await leaveActiveRoom(room.id);closeModal();};
  if(local) document.getElementById("resetChess").onclick=()=>{chess.reset();draw();if(botColor==="w")setTimeout(botMove,350);};
  function draw(animateMove=null) {
    const board = document.getElementById("chessBoard"); if(!board) return;
    const sourceSquare = animateMove?.from ? board.querySelector(`[data-square="${animateMove.from}"]`) : null;
    const sourceRect = sourceSquare?.querySelector(".piece-symbol, .piece-skin-art")?.getBoundingClientRect() || sourceSquare?.getBoundingClientRect() || null;
    board.innerHTML="";
    const matrix=chess.board();
    const ranks=myColor==="b"?[7,6,5,4,3,2,1,0]:[0,1,2,3,4,5,6,7];
    const cols=myColor==="b"?[7,6,5,4,3,2,1,0]:[0,1,2,3,4,5,6,7];
    for(const r of ranks) for(const c of cols) {
      const sq=files[c]+(8-r), piece=matrix[r][c], btn=document.createElement("button");
      btn.className=`square ${(r+c)%2?"dark":"light"}${selected===sq?" selected":""}${legal.includes(sq)?" legal":""}`;
      btn.setAttribute("aria-label",sq);
      btn.dataset.square=sq;
      const pieceSeat = piece ? (piece.color==="w" ? whiteSeat : 1-whiteSeat) : null;
      const pieceSkin = piece ? playerSkinsBySeat?.[pieceSeat] : null;
      if (piece && pieceSkin?.image_url && piece.type === pieceSkin.equipped_piece_type && (pieceSkin.piece_type === "all" || pieceSkin.piece_type === piece.type)) {
        const art=document.createElement("span"); art.className="piece-skin-art";
        const img=document.createElement("img"); img.src=pieceSkin.image_url; img.alt=""; img.loading="lazy";
        const mark=document.createElement("span"); mark.className="piece-skin-mark piece-symbol "+(piece.color==="w"?"piece-white white-piece":"piece-black black-piece"); mark.textContent=PIECES[piece.color+piece.type];
        art.append(img,mark); btn.append(art);
      } else if (piece) {
        const symbol=document.createElement("span");
        symbol.className="piece-symbol "+(piece.color==="w"?"piece-white":"piece-black");
        symbol.textContent=PIECES[piece.color+piece.type];
        btn.append(symbol);
      }
      btn.onclick=()=>clickSquare(sq); board.append(btn);
    }
    if (animateMove?.to && sourceRect && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const destination = board.querySelector(`[data-square="${animateMove.to}"]`);
      const movingPiece = destination?.querySelector(".piece-symbol, .piece-skin-art");
      const targetRect = movingPiece?.getBoundingClientRect();
      if (movingPiece && targetRect) {
        movingPiece.animate(
          [{ transform: `translate(${sourceRect.left-targetRect.left}px,${sourceRect.top-targetRect.top}px) scale(1.08)` }, { transform: "translate(0,0) scale(1)" }],
          { duration: 230, easing: "cubic-bezier(.2,.8,.2,1)" }
        );
      }
    }
    const status = !matchReady && !local
      ? "Waiting for an opponent."
      : chess.isCheckmate() ? "Checkmate."
      : chess.isDraw() ? "Draw."
      : chess.isCheck() ? "Check!"
      : `Turn: ${chess.turn()==="w"?"White":"Black"}.`;
    document.getElementById("chessStatus").textContent = matchReady
      ? `${status} ${isMyTurn()?"Your turn.":"Waiting for your opponent."}`
      : status;
  }
  async function clickSquare(sq) {
    if(busy||chess.isGameOver()||!isMyTurn()) return;
    const piece=chess.get(sq);
    if(selected && legal.includes(sq)) {
      const from = selected; selected = null; legal = [];
      if (local) {
        const move = chess.move({ from, to: sq, promotion: "q" });
        if (move) { draw(move); if (!chess.isGameOver()) setTimeout(botMove, 350); }
      } else {
        await sendMove({ from, to: sq, promotion: "q" });
      }
      return;
    }
    if(piece && piece.color===myColor) {selected=sq;legal=chess.moves({square:sq,verbose:true}).map(m=>m.to);} else {selected=null;legal=[];}
    draw();
  }
  async function sendMove(move) {
    if (busy) return;
    if (!activeChessSocket || activeChessSocket.readyState !== WebSocket.OPEN) {
      toast("The chess server is not connected. Reopen the match.", "error");
      return;
    }
    busy = true;
    selected = null;
    legal = [];
    draw();
    try {
      activeChessSocket.send(JSON.stringify({ type: "move", version: stateVersion, move }));
    } catch (error) {
      busy = false;
      toast(error.message || "Unable to send the move.", "error");
    }
  }

  if (!local) {
    activeChessConnection = connectChessRoom(room.id, {
      onMessage(message) {
        if (message.type === "ready") {
          matchReady = true;
          draw();
        } else if (message.type === "state" && message.fen) {
          if (typeof message.waiting === "boolean") matchReady = !message.waiting;
          const incomingVersion = Number(message.version || 0);
          if (incomingVersion < stateVersion) return;
          if (incomingVersion === stateVersion && message.fen === chess.fen()) {
            draw();
            return;
          }
          try {
            chess.load(message.fen);
            stateVersion = incomingVersion;
            busy = false;
            selected = null;
            legal = [];
            draw(message.move || null);
          } catch {
            toast("The server sent an invalid chess position.", "error");
          }
        } else if (message.type === "error") {
          busy = false;
          if (message.fen) {
            try {
              chess.load(message.fen);
              stateVersion = Number(message.version || stateVersion);
              selected = null;
              legal = [];
              draw();
            } catch {}
          }
          toast(message.error || "The move was rejected.", "error");
        } else if (message.type === "opponent_left") {
          busy = false;
          toast("The other player left the match.", "error");
          void leaveActiveRoom(room.id, false);
          closeModal();
        }
      },
      onClose(event) {
        if (event.code === 4001) {
          toast("The other player disconnected. The match has ended.", "error");
          void leaveActiveRoom(room.id, false);
          closeModal();
        } else if (event.code !== 1000 && activeRoomId === room.id) {
          busy = false;
          toast("Connection to the chess server was lost. Reopen the match.", "error");
        }
      }
    }).then(async socket => {
      if (activeRoomId !== room.id) {
        await requestChessLeave(socket);
        socket.close(1000, "Room no longer active");
        return null;
      }
      activeChessSocket = socket;
      return socket;
    }).catch(error => {
      toast(error.message || "Unable to connect to the chess server.", "error");
      return null;
    });
  }

  function evaluateChessPosition(position) {
    if (position.isCheckmate()) return position.turn() === "w" ? -10000 : 10000;
    if (position.isDraw()) return 0;
    const values = { p:100, n:320, b:330, r:500, q:900, k:0 };
    let score = 0;
    for (const row of position.board()) for (const piece of row) {
      if (!piece) continue;
      score += (piece.color === "w" ? 1 : -1) * values[piece.type];
    }
    return score;
  }
  function chooseBotChessMove(position) {
    const moves = position.moves({ verbose:true });
    if (!moves.length) return null;
    const botIsWhite = botColor === "w";
    let bestScore = botIsWhite ? -Infinity : Infinity;
    let bestMoves = [];
    for (const candidate of moves) {
      const afterBot = new Chess(position.fen());
      afterBot.move({ from:candidate.from, to:candidate.to, promotion:candidate.promotion || "q" });
      let score;
      if (afterBot.isGameOver()) score = evaluateChessPosition(afterBot);
      else {
        score = botIsWhite ? Infinity : -Infinity;
        for (const reply of afterBot.moves({ verbose:true })) {
          const afterReply = new Chess(afterBot.fen());
          afterReply.move({ from:reply.from, to:reply.to, promotion:reply.promotion || "q" });
          const replyScore = evaluateChessPosition(afterReply);
          score = botIsWhite ? Math.min(score,replyScore) : Math.max(score,replyScore);
        }
      }
      if ((botIsWhite && score > bestScore) || (!botIsWhite && score < bestScore)) { bestScore = score; bestMoves = [candidate]; }
      else if (score === bestScore) bestMoves.push(candidate);
    }
    return bestMoves[Math.floor(Math.random() * bestMoves.length)] || moves[0];
  }
  async function botMove() {
    if(chess.isGameOver() || chess.turn() !== botColor) return;
    const choice = chooseBotChessMove(chess);
    if (!choice) return;
    const move=chess.move({ from:choice.from, to:choice.to, promotion:choice.promotion || "q" });
    draw(move);
  }
  draw();
  if(local && botColor==="w") setTimeout(botMove,350);
}

function whiteSeatForRoom(roomId) {
  const firstHexDigit = Number.parseInt(String(roomId).replaceAll("-","").slice(0,1),16);
  return Number.isFinite(firstHexDigit) && firstHexDigit % 2 === 0 ? 0 : 1;
}

function renderTic({room,state,seat,players,local}) {
  let board=state?.state?.board || Array(9).fill(null), turn=state?.state?.turn ?? 0, over=false, busy=false;
  const myMark=seat===0?"X":"O";
  const playerOne = local ? null : players?.find(p=>p.seat===0);
  const playerTwo = local ? null : players?.find(p=>p.seat===1);
  showModal(`<div class="game-top"><div><div class="eyebrow">TIC-TAC-TOE · ${local?"PRACTICE":"MULTIPLAYER"}</div><h2>${escape(room.name)}</h2></div><button class="btn btn-ghost btn-small" id="exitGame">Exit</button></div><div class="game-layout"><div><div class="tic-board" id="ticBoard"></div></div><aside class="game-side"><h3>PLAYERS</h3><div class="game-player-line">✕ ${playerProfileButton(playerOne?.user_id,playerOne?.profiles,local?"You":"Player 1")}</div><div class="game-player-line">○ ${playerProfileButton(playerTwo?.user_id,playerTwo?.profiles,local?"Bot":"Player 2")}</div><div class="game-status-line" id="ticStatus"></div>${local?`<button class="btn btn-primary" id="ticReset">Restart</button>`:""}</aside></div>`, "game-modal");
  bindProfileButtons();
  document.getElementById("exitGame").onclick = async()=>{await leaveActiveRoom(room.id);closeModal();};
  function winner(b){for(const [a,c,d] of [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]])if(b[a]&&b[a]===b[c]&&b[a]===b[d])return b[a];return b.every(Boolean)?"draw":null;}
  async function move(i){
    if(over||busy||board[i]||turn!==seat)return;
    const next=[...board];next[i]=myMark;
    if(local){
      board=next;turn=1-turn;draw();
      if(!winner(board)&&turn===1){
        const scoreBoard = (cells, depth, botTurn) => {
          const result = winner(cells);
          if (result === "O") return 10 - depth;
          if (result === "X") return depth - 10;
          if (result === "draw") return 0;
          let best = botTurn ? -Infinity : Infinity;
          for (let j=0;j<9;j++) if (!cells[j]) {
            cells[j] = botTurn ? "O" : "X";
            const score = scoreBoard(cells, depth+1, !botTurn);
            cells[j] = null;
            best = botTurn ? Math.max(best,score) : Math.min(best,score);
          }
          return best;
        };
        let bestScore=-Infinity,bestMoves=[];
        for(let j=0;j<9;j++) if(!board[j]){
          board[j]="O";
          const score=scoreBoard(board,0,false);
          board[j]=null;
          if(score>bestScore){bestScore=score;bestMoves=[j];}
          else if(score===bestScore)bestMoves.push(j);
        }
        if(bestMoves.length) board[bestMoves[Math.floor(Math.random()*bestMoves.length)]]="O";
        turn=0;draw();
      }
    }
    else {busy=true;try{const {data,error}=await supabase.rpc("submit_game_action",{p_room_id:room.id,p_action:{type:"tic_move",index:i}});if(error)throw error;board=data.state.board;turn=data.state.turn;draw();}catch(e){toast(e.message,"error");}finally{busy=false;}}
  }
  function draw(){const el=document.getElementById("ticBoard");if(!el)return;el.innerHTML="";board.forEach((v,i)=>{const b=document.createElement("button");b.className="tic-cell";b.textContent=v||"";b.disabled=!!v||over;b.onclick=()=>move(i);el.append(b);});const w=winner(board);over=!!w;document.getElementById("ticStatus").textContent=w?(w==="draw"?"Draw.":`${w} wins the match!`):`Turn: ${turn===0?"✕":"○"}${turn===seat?" · Your move.":" · Waiting."}`;}
  if(local)document.getElementById("ticReset").onclick=()=>{board=Array(9).fill(null);turn=0;over=false;draw();};
  if(!local)activeChannel=supabase.channel(`game-${room.id}`).on("postgres_changes",{event:"UPDATE",schema:"public",table:"game_states",filter:`room_id=eq.${room.id}`},p=>{board=p.new.state.board;turn=p.new.state.turn;draw();}).subscribe();
  draw();
}

function renderWar({room,state,seat,players,local,cardAppearance=null}) {
  let round=state?.state?.round||0, myDeck=state?.state?.decks?.[seat]||[], otherDeck=state?.state?.decks?.[1-seat]||[], busy=false;
  if(local && !myDeck.length){const deck=Array.from({length:52},(_,i)=>i);shuffle(deck);myDeck=deck.slice(0,26);otherDeck=deck.slice(26);}
  let last=state?.state?.last||null;
  const warPlayerOne = local ? null : players?.find(p=>p.seat===seat);
  const warPlayerTwo = local ? null : players?.find(p=>p.seat!==seat);
  showModal(`<div class="game-top"><div><div class="eyebrow">WAR · ${local?"PRACTICE":"MULTIPLAYER"}</div><h2>${escape(room.name)}</h2></div><button class="btn btn-ghost btn-small" id="exitGame">Exit</button></div><div class="war-table"><div class="war-player-strip">${playerProfileButton(warPlayerOne?.user_id,warPlayerOne?.profiles,local?"You":"Player")}${playerProfileButton(warPlayerTwo?.user_id,warPlayerTwo?.profiles,local?"Bot":"Opponent")}</div><div class="war-cards"><div><div class="playing-card" id="myCard">?</div><p>Your card</p></div><div style="font-size:20px;color:#a78bfa">VS</div><div><div class="playing-card" id="otherCard">?</div><p>Opponent</p></div></div><h3 id="warResult">Round ${round}</h3><button class="btn btn-primary" id="playWar">Draw cards</button><p id="warScore">Click to play a round.</p></div>`, "game-modal");
  bindProfileButtons();
  document.getElementById("exitGame").onclick = async()=>{await leaveActiveRoom(room.id);closeModal();};
  function renderPlayingCard(element, value) {
    const ranks=["2","3","4","5","6","7","8","9","10","J","Q","K","A"];
    const suits=[
      {symbol:"♣",name:"clubs",red:false},
      {symbol:"♦",name:"diamonds",red:true},
      {symbol:"♥",name:"hearts",red:true},
      {symbol:"♠",name:"spades",red:false}
    ];
    const rankIndex=value%13;
    const suit=suits[Math.floor(value/13)]||suits[0];
    const rank=ranks[rankIndex];
    const court=["J","Q","K"].includes(rank);
    const ace=rank==="A";
    const pipCount=rankIndex+2;
    const positions={
      2:["top","bottom"],
      3:["top","center","bottom"],
      4:["top-left","top-right","bottom-left","bottom-right"],
      5:["top-left","top-right","center","bottom-left","bottom-right"],
      6:["top-left","top-right","middle-left","middle-right","bottom-left","bottom-right"],
      7:["top-left","top-right","middle-left","middle-right","bottom-left","bottom-right","center"],
      8:["top-left","top-right","middle-left","middle-right","bottom-left","bottom-right","upper-center","lower-center"],
      9:["top-left","top-right","middle-left","middle-right","bottom-left","bottom-right","upper-center","center","lower-center"],
      10:["top-left","top-right","middle-left","middle-right","bottom-left","bottom-right","upper-left","upper-right","lower-left","lower-right"]
    };
    const pipMarkup=(positions[pipCount]||[]).map(position=>`<span class="card-pip ${position}">${suit.symbol}</span>`).join("");
    const faceMarkup=court
      ? `<div class="card-face-figure"><span class="figure-crown">${rank==="J"?"♞":rank==="Q"?"♛":"♚"}</span><strong>${rank}</strong><small>${rank==="J"?"KNIGHT":rank==="Q"?"QUEEN":"KING"}</small></div>`
      : ace
        ? `<div class="card-ace">${suit.symbol}</div>`
        : `<div class="card-pips">${pipMarkup}</div>`;
    element.className=`playing-card ${suit.red?"red":"black"} ${court?"court-card":""} ${ace?"ace-card":""}`;
    element.style.backgroundImage="";
    element.innerHTML=`
      <span class="card-corner card-corner-top"><strong>${rank}</strong><span>${suit.symbol}</span></span>
      <span class="card-center">${faceMarkup}</span>
      <span class="card-corner card-corner-bottom"><strong>${rank}</strong><span>${suit.symbol}</span></span>
      <span class="card-suit-watermark">${suit.symbol}</span>`;
    if(cardAppearance?.image_url){
      element.style.backgroundImage=`linear-gradient(#19181e99,#19181e99),url("${cardAppearance.image_url}")`;
      element.classList.add("custom-card-art");
    }
  }
  function showCards(a,b,result){
    const aEl=document.getElementById("myCard"),bEl=document.getElementById("otherCard");
    renderPlayingCard(aEl,a);
    renderPlayingCard(bEl,b);
    [aEl,bEl].forEach((card,index)=>{
      card.classList.remove("card-deal");
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        void card.offsetWidth;
        card.classList.add("card-deal");
        card.animate(
          [
            { transform: "translateY(-48px) rotateY(88deg) scale(.82)", opacity: 0 },
            { transform: "translateY(0) rotateY(-12deg) scale(1.03)", opacity: 1, offset: .72 },
            { transform: "translateY(0) rotateY(0) scale(1)", opacity: 1 }
          ],
          { duration: 520, delay: index*115, easing: "cubic-bezier(.2,.75,.25,1)" }
        );
      }
    });
    document.getElementById("warResult").textContent=result;
    const rank=value=>["2","3","4","5","6","7","8","9","10","J","Q","K","A"][value%13];
    const suit=value=>["♣","♦","♥","♠"][Math.floor(value/13)]||"♣";
    document.getElementById("warScore").textContent=`Your card: ${rank(a)}${suit(a)} · Opponent: ${rank(b)}${suit(b)}`;
  }
  document.getElementById("playWar").onclick=async()=>{
    if(busy)return;
    if(local){
      if(!myDeck.length||!otherDeck.length){
        document.getElementById("warResult").textContent=myDeck.length?"You win the match!":"The bot wins the match.";
        document.getElementById("playWar").disabled=true;
        return;
      }
      const a=myDeck.shift(),b=otherDeck.shift();
      const rankA=a%13,rankB=b%13;
      let result;
      if(rankA>rankB){myDeck.push(a,b);result="You win the round!";}
      else if(rankB>rankA){otherDeck.push(b,a);result="The bot wins the round.";}
      else {myDeck.push(a);otherDeck.push(b);result="Tie — both cards return to the bottom of their decks.";}
      showCards(a,b,result);round++;
      if(!myDeck.length||!otherDeck.length){
        document.getElementById("warResult").textContent=myDeck.length?"You win the match!":"The bot wins the match.";
        document.getElementById("playWar").disabled=true;
      }
      return;
    }
    busy=true;try{const {data,error}=await supabase.rpc("submit_game_action",{p_room_id:room.id,p_action:{type:"war_draw"}});if(error)throw error;state=data;round=data.state.round;last=data.state.last;if(last)showCards(last[seat],last[1-seat],last[seat]>last[1-seat]?"You win the round!":last[seat]<last[1-seat]?"Your opponent wins the round.":"Tie!");}catch(e){toast(e.message,"error");}finally{busy=false;}
  };
  if(!local)activeChannel=supabase.channel(`game-${room.id}`).on("postgres_changes",{event:"UPDATE",schema:"public",table:"game_states",filter:`room_id=eq.${room.id}`},p=>{state=p.new;round=state.state.round;last=state.state.last;if(last)showCards(last[seat],last[1-seat],"Round updated");}).subscribe();
}
function shuffle(a){for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];}return a;}
function escape(s=""){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
async function launchLocalGame(type){const room={id:"local",name:"Bot match",game_type:type};if(type==="chess")renderChess({room,state:{state:{fen:"start"}},seat:0,players:[],local:true,chessSkinsBySeat:{0:await getDefaultChessSkin()}});else if(type==="tictactoe")renderTic({room,state:{state:{board:Array(9).fill(null),turn:0}},seat:0,players:[],local:true});else renderWar({room,state:{state:{}},seat:0,players:[],local:true,cardAppearance:await getDefaultCardAppearance()});}
