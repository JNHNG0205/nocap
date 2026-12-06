// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Governed} from "./governance/Governed.sol";
import {IBurnableERC20} from "./interfaces/IBurnableERC20.sol";

/// @notice Seller stake with two-step withdrawal, link challenges and governed slash (spec §6.2).
/// Stake funds only go back to the seller (withdraw) or out through executeSlash (onlyGovernance):
/// challengerShareBps to the challenger, the rest sent to BURN (0x...dEaD). Bonds go to the challenger (slash) or the seller (expiry).
contract SellerStake is Governed {
    enum ChallengeStatus { None, Open, Executed, Expired }

    struct Challenge {
        address seller;
        address buyer;
        address challenger;
        uint256 fakeAmount;
        uint256 bond;
        uint64 expiresAt;
        ChallengeStatus status;
    }

    struct WithdrawRequest {
        uint256 amount;
        uint64 readyAt;
    }

    /// @dev MockUSDC has no burn(), so the slashed remainder goes to the dead address (TRD 9.4).
    address public constant BURN = 0x000000000000000000000000000000000000dEaD;

    IBurnableERC20 public immutable token;
    uint256 public immutable challengeBond;
    uint64 public immutable challengeTtl;
    uint64 public immutable withdrawDelay;
    uint16 public immutable slashMultiple;
    uint16 public immutable challengerShareBps;

    // Storage layout: slot 0 governance (Governed), slot 1 stakeOf. Keep order stable.
    mapping(address => uint256) public stakeOf;
    mapping(address => uint256) public openChallenges; // count of status==Open (expired-but-unclosed still counts)
    mapping(address => WithdrawRequest) public withdrawRequestOf;
    mapping(uint256 => Challenge) public challenges; // ids start at 1
    uint256 public nextChallengeId;

    event Staked(address indexed seller, uint256 amount, uint256 newStake);
    event WithdrawRequested(address indexed seller, uint256 amount, uint64 readyAt);
    event Withdrawn(address indexed seller, uint256 paid);
    event LinkSubmitted(
        uint256 indexed id,
        address indexed seller,
        address buyer,
        address indexed challenger,
        uint256 fakeAmount,
        string evidenceCid,
        uint64 expiresAt
    );
    event SlashDisputed(uint256 indexed id, address indexed seller, string evidenceCid);
    event SlashExecuted(
        uint256 indexed id,
        address indexed seller,
        address buyer,
        address indexed challenger,
        uint256 slashed,
        uint256 reward,
        uint256 burned
    );
    event ChallengeExpired(uint256 indexed id, address indexed seller, uint256 bond);

    error BadParams();
    error ZeroAmount();
    error ExceedsStake();
    error NoWithdrawRequest();
    error WithdrawNotReady(uint64 readyAt);
    error OpenChallenges(uint256 count);
    error TransferFailed();
    error NoStake();
    error EmptyEvidence();
    error NotChallengeSeller();
    error ChallengeNotOpen();
    error ChallengeIsExpired();
    error ChallengeNotExpired();
    error AmountExceedsCap(uint256 amount, uint256 cap);

    constructor(
        IBurnableERC20 token_,
        address governance_,
        uint256 challengeBond_,
        uint64 challengeTtl_,
        uint64 withdrawDelay_,
        uint16 slashMultiple_,
        uint16 challengerShareBps_
    ) Governed(governance_) {
        if (challengerShareBps_ > 10_000 || slashMultiple_ < 1 || challengeTtl_ == 0) revert BadParams();
        token = token_;
        challengeBond = challengeBond_;
        challengeTtl = challengeTtl_;
        withdrawDelay = withdrawDelay_;
        slashMultiple = slashMultiple_;
        challengerShareBps = challengerShareBps_;
    }

    function stake(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        // Plain bool check, no SafeERC20: MockUSDC returns true or reverts.
        if (!token.transferFrom(msg.sender, address(this), amount)) revert TransferFailed();
        uint256 newStake = stakeOf[msg.sender] + amount;
        stakeOf[msg.sender] = newStake;
        emit Staked(msg.sender, amount, newStake);
    }

    function requestWithdraw(uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        if (amount > stakeOf[msg.sender]) revert ExceedsStake();
        uint64 readyAt = uint64(block.timestamp) + withdrawDelay;
        withdrawRequestOf[msg.sender] = WithdrawRequest(amount, readyAt);
        emit WithdrawRequested(msg.sender, amount, readyAt);
    }

    function withdraw() external {
        WithdrawRequest memory req = withdrawRequestOf[msg.sender];
        if (req.readyAt == 0) revert NoWithdrawRequest();
        if (block.timestamp < req.readyAt) revert WithdrawNotReady(req.readyAt);
        uint256 open = openChallenges[msg.sender];
        if (open != 0) revert OpenChallenges(open);
        uint256 staked = stakeOf[msg.sender];
        uint256 paid = req.amount < staked ? req.amount : staked;
        delete withdrawRequestOf[msg.sender];
        stakeOf[msg.sender] = staked - paid;
        if (!token.transfer(msg.sender, paid)) revert TransferFailed();
        emit Withdrawn(msg.sender, paid);
    }

    function submitLink(address seller, address buyer, string calldata evidenceCid, uint256 fakeAmount)
        external
        returns (uint256 id)
    {
        if (stakeOf[seller] == 0) revert NoStake();
        if (bytes(evidenceCid).length == 0) revert EmptyEvidence();
        if (fakeAmount == 0) revert ZeroAmount();
        id = ++nextChallengeId;
        uint64 expiresAt = uint64(block.timestamp) + challengeTtl;
        challenges[id] = Challenge(seller, buyer, msg.sender, fakeAmount, challengeBond, expiresAt, ChallengeStatus.Open);
        openChallenges[seller]++;
        if (!token.transferFrom(msg.sender, address(this), challengeBond)) revert TransferFailed();
        emit LinkSubmitted(id, seller, buyer, msg.sender, fakeAmount, evidenceCid, expiresAt);
    }

    function disputeSlash(uint256 id, string calldata evidenceCid) external {
        Challenge storage c = challenges[id];
        if (msg.sender != c.seller) revert NotChallengeSeller();
        if (c.status != ChallengeStatus.Open) revert ChallengeNotOpen();
        if (block.timestamp >= c.expiresAt) revert ChallengeIsExpired();
        if (bytes(evidenceCid).length == 0) revert EmptyEvidence();
        emit SlashDisputed(id, msg.sender, evidenceCid);
    }

    /// @dev Clamps to the remaining stake instead of reverting, so a second pending slash still executes.
    function executeSlash(uint256 id, uint256 amount) external onlyGovernance {
        Challenge storage c = challenges[id];
        if (c.status != ChallengeStatus.Open) revert ChallengeNotOpen();
        if (block.timestamp >= c.expiresAt) revert ChallengeIsExpired();
        if (amount == 0) revert ZeroAmount();
        // Saturating cap: a huge fakeAmount must not make the challenge un-executable via overflow.
        uint256 cap = c.fakeAmount > type(uint256).max / slashMultiple ? type(uint256).max : c.fakeAmount * slashMultiple;
        if (amount > cap) revert AmountExceedsCap(amount, cap);
        address seller = c.seller;
        uint256 staked = stakeOf[seller];
        if (staked == 0) revert NoStake();

        uint256 slashed = amount < staked ? amount : staked;
        uint256 reward = slashed * challengerShareBps / 10_000;
        uint256 burned = slashed - reward;
        stakeOf[seller] = staked - slashed;
        c.status = ChallengeStatus.Executed;
        openChallenges[seller]--;

        if (!token.transfer(c.challenger, reward + c.bond)) revert TransferFailed();
        if (burned != 0 && !token.transfer(BURN, burned)) revert TransferFailed();
        emit SlashExecuted(id, seller, c.buyer, c.challenger, slashed, reward, burned);
    }

    function closeExpired(uint256 id) external {
        Challenge storage c = challenges[id];
        if (c.status != ChallengeStatus.Open) revert ChallengeNotOpen();
        if (block.timestamp < c.expiresAt) revert ChallengeNotExpired();
        address seller = c.seller;
        c.status = ChallengeStatus.Expired;
        openChallenges[seller]--;
        if (!token.transfer(seller, c.bond)) revert TransferFailed();
        emit ChallengeExpired(id, seller, c.bond);
    }
}
