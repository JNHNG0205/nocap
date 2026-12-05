// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SellerStake} from "../src/SellerStake.sol";
import {Governed} from "../src/governance/Governed.sol";
import {IBurnableERC20} from "../src/interfaces/IBurnableERC20.sol";
import {MockBurnableToken} from "./mocks/MockBurnableToken.sol";

contract SellerStakeTest is Test {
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

    MockBurnableToken token;
    SellerStake ss;
    address gov = address(0x60);
    address seller = address(0x5E11);
    address buyer = address(0xB0B);
    address challenger = address(0xC4A1);

    function setUp() public {
        token = new MockBurnableToken();
        ss = new SellerStake(IBurnableERC20(address(token)), gov, 1e6, 3 days, 1 days, 5, 2000);
        token.mint(seller, 100e6);
        vm.prank(seller);
        token.approve(address(ss), type(uint256).max);
        token.mint(challenger, 10e6);
        vm.prank(challenger);
        token.approve(address(ss), type(uint256).max);
    }

    function _submit(uint256 fake) internal returns (uint256 id) {
        vm.prank(challenger);
        id = ss.submitLink(seller, buyer, "bafyEvidence", fake);
    }

    function _status(uint256 id) internal view returns (SellerStake.ChallengeStatus st) {
        (,,,,,, st) = ss.challenges(id);
    }

    function _expiresAt(uint256 id) internal view returns (uint64 e) {
        (,,,,, e,) = ss.challenges(id);
    }

    function _stake(uint256 a) internal { vm.prank(seller); ss.stake(a); }

    function test_constructorBounds() public {
        IBurnableERC20 t = IBurnableERC20(address(token));
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 3 days, 1 days, 5, 10_001);
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 3 days, 1 days, 0, 2000);
        vm.expectRevert(SellerStake.BadParams.selector);
        new SellerStake(t, gov, 1e6, 0, 1 days, 5, 2000);
    }

    function test_stake() public {
        vm.expectEmit(true, false, false, true);
        emit Staked(seller, 50e6, 50e6);
        _stake(50e6);
        assertEq(ss.stakeOf(seller), 50e6);
        assertEq(token.balanceOf(address(ss)), 50e6);
        assertEq(token.balanceOf(seller), 50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.stake(0);
    }

    function test_requestWithdraw_exceedsStake() public {
        _stake(50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ExceedsStake.selector);
        ss.requestWithdraw(50e6 + 1);
    }

    function test_requestWithdraw_zero() public {
        _stake(50e6);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.requestWithdraw(0);
    }

    function test_requestWithdraw_overwrites() public {
        _stake(50e6);
        vm.startPrank(seller);
        ss.requestWithdraw(10e6);
        vm.warp(block.timestamp + 5);
        uint64 readyAt = uint64(block.timestamp + 1 days);
        vm.expectEmit(true, false, false, true);
        emit WithdrawRequested(seller, 20e6, readyAt);
        ss.requestWithdraw(20e6);
        vm.stopPrank();
        (uint256 amt, uint64 r) = ss.withdrawRequestOf(seller);
        assertEq(amt, 20e6);
        assertEq(r, readyAt);
    }

    function test_withdraw_beforeReady() public {
        _stake(50e6);
        vm.startPrank(seller);
        ss.requestWithdraw(20e6);
        (, uint64 readyAt) = ss.withdrawRequestOf(seller);
        vm.warp(readyAt - 1);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.WithdrawNotReady.selector, readyAt));
        ss.withdraw();
    }

    function test_withdraw_afterDelay() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(20e6);
        vm.warp(block.timestamp + 1 days);
        vm.expectEmit(true, false, false, true);
        emit Withdrawn(seller, 20e6);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 70e6);
        assertEq(ss.stakeOf(seller), 30e6);
        (uint256 amt, uint64 r) = ss.withdrawRequestOf(seller);
        assertEq(amt, 0);
        assertEq(r, 0);
    }

    function test_withdraw_noRequest() public {
        vm.prank(seller);
        vm.expectRevert(SellerStake.NoWithdrawRequest.selector);
        ss.withdraw();
    }

    function test_withdraw_paysMinOfRequestAndStake() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(40e6);
        // Task 9 adds the real path (slash); simulate stake reduction. stakeOf is slot 1 (after governance in slot 0).
        bytes32 slot = keccak256(abi.encode(seller, uint256(1)));
        vm.store(address(ss), slot, bytes32(uint256(15e6)));
        assertEq(ss.stakeOf(seller), 15e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 50e6 + 15e6);
        assertEq(ss.stakeOf(seller), 0);
    }

    // ---------------- Task 9: challenges, slash, expiry ----------------

    function test_submitLink_requiresStake_evidence_amount() public {
        vm.startPrank(challenger);
        vm.expectRevert(SellerStake.NoStake.selector);
        ss.submitLink(seller, buyer, "bafyEvidence", 5e6);
        vm.stopPrank();
        _stake(50e6);
        vm.startPrank(challenger);
        vm.expectRevert(SellerStake.EmptyEvidence.selector);
        ss.submitLink(seller, buyer, "", 5e6);
        // Zero fakeAmount: spec requires fakeAmount > 0 (cap would be 0, nothing to slash).
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.submitLink(seller, buyer, "bafyEvidence", 0);
        vm.stopPrank();
        assertEq(ss.nextChallengeId(), 0);
        assertEq(token.balanceOf(challenger), 10e6);
    }

    function test_submitLink_pullsBond_opens() public {
        _stake(50e6);
        uint64 expiresAt = uint64(block.timestamp + 3 days);
        vm.expectEmit(true, true, true, true);
        emit LinkSubmitted(1, seller, buyer, challenger, 5e6, "bafyEvidence", expiresAt);
        uint256 id = _submit(5e6);
        assertEq(id, 1);
        assertEq(ss.nextChallengeId(), 1);
        assertEq(ss.openChallenges(seller), 1);
        assertEq(token.balanceOf(challenger), 9e6);
        assertEq(token.balanceOf(address(ss)), 51e6);
        (address s_, address b_, address c_, uint256 fake, uint256 bond, uint64 e, SellerStake.ChallengeStatus st) =
            ss.challenges(id);
        assertEq(s_, seller);
        assertEq(b_, buyer);
        assertEq(c_, challenger);
        assertEq(fake, 5e6);
        assertEq(bond, 1e6);
        assertEq(e, expiresAt);
        assertEq(uint8(st), uint8(SellerStake.ChallengeStatus.Open));
        assertEq(_submit(1e6), 2);
        assertEq(ss.openChallenges(seller), 2);
    }

    function test_dispute_onlySeller_whileOpen() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.prank(buyer);
        vm.expectRevert(SellerStake.NotChallengeSeller.selector);
        ss.disputeSlash(id, "bafyRebuttal");
        vm.prank(seller);
        vm.expectRevert(SellerStake.EmptyEvidence.selector);
        ss.disputeSlash(id, "");
        // Unknown id: seller is zero, so caller never matches.
        vm.prank(seller);
        vm.expectRevert(SellerStake.NotChallengeSeller.selector);
        ss.disputeSlash(99, "bafyRebuttal");
        vm.expectEmit(true, true, false, true);
        emit SlashDisputed(id, seller, "bafyRebuttal");
        vm.prank(seller);
        ss.disputeSlash(id, "bafyRebuttal");
        assertEq(uint8(_status(id)), uint8(SellerStake.ChallengeStatus.Open));
        // Boundary: exactly at expiresAt is expired.
        vm.warp(_expiresAt(id));
        vm.prank(seller);
        vm.expectRevert(SellerStake.ChallengeIsExpired.selector);
        ss.disputeSlash(id, "bafyRebuttal");
    }

    function test_dispute_afterClose_notOpen() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.warp(_expiresAt(id));
        ss.closeExpired(id);
        vm.prank(seller);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.disputeSlash(id, "bafyRebuttal");
    }

    function test_executeSlash_onlyGovernance() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.prank(challenger);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, challenger));
        ss.executeSlash(id, 25e6);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(Governed.NotGovernance.selector, seller));
        ss.executeSlash(id, 25e6);
    }

    function test_executeSlash_capAt5x() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.prank(gov);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.AmountExceedsCap.selector, 25e6 + 1, 25e6));
        ss.executeSlash(id, 25e6 + 1);
        vm.prank(gov);
        vm.expectRevert(SellerStake.ZeroAmount.selector);
        ss.executeSlash(id, 0);
        vm.prank(gov);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.executeSlash(99, 1);
    }

    function test_executeSlash_payout() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        uint256 supply = token.totalSupply();
        vm.expectEmit(true, true, true, true);
        emit SlashExecuted(id, seller, buyer, challenger, 25e6, 5e6, 20e6);
        vm.prank(gov);
        ss.executeSlash(id, 25e6);
        assertEq(token.balanceOf(challenger), 9e6 + 5e6 + 1e6); // 20% reward + bond back
        assertEq(supply - token.totalSupply(), 20e6);
        assertEq(ss.stakeOf(seller), 25e6);
        assertEq(token.balanceOf(address(ss)), 25e6);
        assertEq(ss.openChallenges(seller), 0);
        assertEq(uint8(_status(id)), uint8(SellerStake.ChallengeStatus.Executed));
        // Double execute.
        vm.prank(gov);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.executeSlash(id, 1);
        // Can't close an executed challenge either.
        vm.warp(_expiresAt(id));
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.closeExpired(id);
    }

    function test_executeSlash_justBeforeExpiry() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.warp(_expiresAt(id) - 1);
        vm.prank(gov);
        ss.executeSlash(id, 25e6);
        assertEq(uint8(_status(id)), uint8(SellerStake.ChallengeStatus.Executed));
    }

    function test_executeSlash_roundsRewardDown() public {
        _stake(50e6);
        uint256 id1 = _submit(1);
        uint256 id2 = _submit(1);
        uint256 supply = token.totalSupply();
        vm.startPrank(gov);
        // 3 * 2000 / 10000 = 0.6 -> 0 reward, all 3 burned.
        vm.expectEmit(true, true, true, true);
        emit SlashExecuted(id1, seller, buyer, challenger, 3, 0, 3);
        ss.executeSlash(id1, 3);
        // 5 * 2000 / 10000 = 1 reward, 4 burned.
        vm.expectEmit(true, true, true, true);
        emit SlashExecuted(id2, seller, buyer, challenger, 5, 1, 4);
        ss.executeSlash(id2, 5);
        vm.stopPrank();
        assertEq(supply - token.totalSupply(), 7);
        assertEq(token.balanceOf(challenger), 10e6 + 1);
        assertEq(ss.stakeOf(seller), 50e6 - 8);
    }

    function test_executeSlash_clampsToRemainingStake() public {
        _stake(30e6);
        uint256 id1 = _submit(5e6);
        uint256 id2 = _submit(5e6);
        uint256 id3 = _submit(5e6);
        vm.startPrank(gov);
        ss.executeSlash(id1, 25e6);
        assertEq(ss.stakeOf(seller), 5e6);
        vm.expectEmit(true, true, true, true);
        emit SlashExecuted(id2, seller, buyer, challenger, 5e6, 1e6, 4e6);
        ss.executeSlash(id2, 25e6);
        assertEq(ss.stakeOf(seller), 0);
        // Nothing left to slash.
        vm.expectRevert(SellerStake.NoStake.selector);
        ss.executeSlash(id3, 1);
        vm.stopPrank();
        assertEq(ss.openChallenges(seller), 1);
        // Contract holds only id3's bond.
        assertEq(token.balanceOf(address(ss)), 1e6);
    }

    function test_executeSlash_afterExpiry_reverts() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.warp(_expiresAt(id));
        vm.prank(gov);
        vm.expectRevert(SellerStake.ChallengeIsExpired.selector);
        ss.executeSlash(id, 25e6);
    }

    function test_closeExpired() public {
        _stake(50e6);
        uint256 id = _submit(5e6);
        vm.warp(_expiresAt(id) - 1);
        vm.expectRevert(SellerStake.ChallengeNotExpired.selector);
        ss.closeExpired(id);
        vm.warp(_expiresAt(id));
        vm.expectEmit(true, true, false, true);
        emit ChallengeExpired(id, seller, 1e6);
        vm.prank(buyer); // anyone
        ss.closeExpired(id);
        assertEq(token.balanceOf(seller), 50e6 + 1e6);
        assertEq(uint8(_status(id)), uint8(SellerStake.ChallengeStatus.Expired));
        assertEq(ss.openChallenges(seller), 0);
        assertEq(ss.stakeOf(seller), 50e6);
        vm.prank(gov);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.executeSlash(id, 1);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.closeExpired(id);
        vm.expectRevert(SellerStake.ChallengeNotOpen.selector);
        ss.closeExpired(99);
    }

    function test_withdraw_blockedByOpenChallenge() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(50e6);
        uint256 id = _submit(5e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.OpenChallenges.selector, 1));
        ss.withdraw();
        // Expired but unclosed still blocks.
        vm.warp(_expiresAt(id));
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.OpenChallenges.selector, 1));
        ss.withdraw();
        ss.closeExpired(id);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 100e6 + 1e6);
        assertEq(token.balanceOf(address(ss)), 0);
    }

    function test_withdraw_afterExecuteSlash_paysRemainder() public {
        _stake(50e6);
        vm.prank(seller);
        ss.requestWithdraw(50e6);
        uint256 id = _submit(5e6);
        vm.warp(block.timestamp + 1 days);
        vm.prank(seller);
        vm.expectRevert(abi.encodeWithSelector(SellerStake.OpenChallenges.selector, 1));
        ss.withdraw();
        vm.prank(gov);
        ss.executeSlash(id, 25e6);
        vm.prank(seller);
        ss.withdraw();
        assertEq(token.balanceOf(seller), 50e6 + 25e6);
        assertEq(token.balanceOf(address(ss)), 0);
    }

    /// Conservation: everything that came in (stake + bond) leaves as transfers or burn, or stays as stake.
    function testFuzz_slashConservation(uint256 stakeAmt, uint256 fake, uint256 amount, uint16 bps) public {
        stakeAmt = bound(stakeAmt, 1, 100e6);
        fake = bound(fake, 1, type(uint128).max);
        bps = uint16(bound(bps, 0, 10_000));
        SellerStake s2 = new SellerStake(IBurnableERC20(address(token)), gov, 1e6, 3 days, 1 days, 5, bps);
        uint256 cap = fake * 5;
        amount = bound(amount, 1, cap);
        vm.prank(seller);
        token.approve(address(s2), type(uint256).max);
        vm.prank(challenger);
        token.approve(address(s2), type(uint256).max);
        vm.prank(seller);
        s2.stake(stakeAmt);
        vm.prank(challenger);
        uint256 id = s2.submitLink(seller, buyer, "bafyEvidence", fake);

        uint256 inAmt = stakeAmt + 1e6;
        uint256 chBefore = token.balanceOf(challenger);
        uint256 supplyBefore = token.totalSupply();
        vm.prank(gov);
        s2.executeSlash(id, amount);
        uint256 toChallenger = token.balanceOf(challenger) - chBefore;
        uint256 burned = supplyBefore - token.totalSupply();
        uint256 slashed = amount < stakeAmt ? amount : stakeAmt;

        assertEq(toChallenger + burned + token.balanceOf(address(s2)), inAmt);
        assertEq(token.balanceOf(address(s2)), s2.stakeOf(seller));
        assertEq(s2.stakeOf(seller), stakeAmt - slashed);
        assertEq(toChallenger, slashed * bps / 10_000 + 1e6);
        assertEq(burned, slashed - slashed * bps / 10_000);
    }

    function test_executeSlash_hugeFakeAmount_capSaturates() public {
        _stake(50e6);
        uint256 id = _submit(type(uint256).max);
        vm.prank(gov);
        ss.executeSlash(id, type(uint256).max); // no overflow panic; clamps to stake
        assertEq(ss.stakeOf(seller), 0);
        assertEq(token.balanceOf(challenger), 9e6 + 10e6 + 1e6);
    }
}
