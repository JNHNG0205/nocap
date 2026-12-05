// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Governed} from "./governance/Governed.sol";
import {IBurnableERC20} from "./interfaces/IBurnableERC20.sol";

/// @notice Seller stake with two-step withdrawal (spec §6.2). Challenge/slash lands in Task 9.
/// Stake funds only go back to the seller (withdraw) or, later, through governed slash.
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

    error BadParams();
    error ZeroAmount();
    error ExceedsStake();
    error NoWithdrawRequest();
    error WithdrawNotReady(uint64 readyAt);
    error OpenChallenges(uint256 count);
    error TransferFailed();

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
}
